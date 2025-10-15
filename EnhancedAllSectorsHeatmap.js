import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import * as d3 from 'd3';
import { useDataContext } from '../contexts/DataContext';
import { getStockColorHex } from '../utils/colorUtils';
import io from 'socket.io-client';
import { getApiBaseUrl, getApiUrl } from '../config';

// 🐛 全局模块加载日志
if (typeof window !== 'undefined') {
  console.log('🚀 [模块加载] EnhancedAllSectorsHeatmap模块已加载');
  window.enhancedHeatmapModuleLoaded = true;
}

const EnhancedAllSectorsHeatmap = () => {
  // 🐛 全局调试：立即在window对象上添加日志
  if (typeof window !== 'undefined') {
    window.enhancedHeatmapLoaded = true;
    console.log('🎨 [EnhancedHeatmap] 组件正在渲染...');
    console.log('🎨 [EnhancedHeatmap] 当前时间:', new Date().toLocaleTimeString());
    console.log('🎨 [EnhancedHeatmap] 组件ID:', Math.random().toString(36).substr(2, 9));
  }

  // 🐛 定时调试日志
  setTimeout(() => {
    console.log('⏰ [EnhancedHeatmap] 定时日志执行，检查组件状态');
    console.log('⏰ 当前allData数量:', Object.keys(allData || {}).length);
    console.log('⏰ 当前socket状态:', socket?.connected);
    console.log('⏰ 当前wsDataSource:', wsDataSource);
  }, 2000);
  
  // 缓存配置
  const CACHE_KEY = 'enhanced_heatmap_marketcap_data';
  const CACHE_TTL = 30 * 60 * 1000; // 30分钟缓存
  const CACHE_VERSION = '1.0'; // 缓存版本，用于清除旧格式缓存

  // 使用统一数据上下文
  const {
    loading: contextLoading,
    errors,
    loadAPIData,
    getCustomSectors,
    getCustomSectorData
  } = useDataContext();

  const [allData, setAllData] = useState({});
  const [marketCapData, setMarketCapData] = useState({}); // Yahoo Finance 市值数据
  const [realtimeData, setRealtimeData] = useState({}); // 实时行情数据
  // 🔄 从 localStorage 初始化数据源设置，实现与 API Config 页面同步
  const [wsDataSource, setWsDataSource] = useState(() => {
    return localStorage.getItem('wsDataSource') || 'both';
  }); // WebSocket 数据源: 'tiingo', 'yahoo', 'both'
  const [wsStatus, setWsStatus] = useState('disconnected'); // WebSocket连接状态: 'connected', 'connecting', 'disconnected'
  const [loading, setLoading] = useState(true); // 加载状态
  const [error, setError] = useState(null);
  const [autoUpdate, setAutoUpdate] = useState(false);
  const [lastUpdateTime, setLastUpdateTime] = useState(null);
  const [cacheInfo, setCacheInfo] = useState({ used: false, timestamp: null, count: 0 }); // 缓存信息
  const [currentView, setCurrentView] = useState('combined'); // 'combined', 'sector-detail'
  const [selectedSector, setSelectedSector] = useState(null);
  const [progressInfo, setProgressInfo] = useState({ currentBatch: 0, totalBatches: 0, percentage: 0, processedStocks: 0, totalStocks: 0, currentStock: null }); // 进度信息
  const [socket, setSocket] = useState(null);
  const [availableStocks, setAvailableStocks] = useState([]); // 🔄 从服务器动态加载的股票列表
  const heatmapRef = useRef(null);
  const loadingRef = useRef(false); // 防止并发加载
  const updateQueueRef = useRef([]); // 实时更新队列
  const rafIdRef = useRef(null); // RequestAnimationFrame ID
  const socketRef = useRef(null); // Socket.io引用
  const initialPricesRef = useRef({}); // 保存每个股票的初始价格（用于计算总涨跌幅）
  const realtimeDataRef = useRef({}); // 🔧 使用ref存储最新实时数据，避免闭包陷阱
  const hasRenderedRef = useRef(false); // 🔧 标记是否已完成初始渲染
  const prevViewRef = useRef('combined'); // 🔧 跟踪前一个视图状态，用于检测视图切换
  const renderRetryCountRef = useRef(0); // 🔧 渲染重试计数器，用于容器尺寸为0时递增延迟重试

  // 从 context 获取数据，如果 context loading 则使用 loading state
  const marketCapDataFromContext = contextLoading.api ? {} : marketCapData;

  // 🔄 从服务器加载可用股票列表（方案B：不去重，允许同一股票出现在多个板块）
  const loadAvailableStocksFromServer = useCallback(async () => {
    try {
      const API_BASE = getApiUrl(); // 使用配置的API地址 (返回 http://localhost:5001/api)
      const response = await fetch(`${API_BASE}/v1/sectors`); // 🔧 getApiUrl() 已包含 /api 前缀
      
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const result = await response.json();
      if (!result.success) {
        throw new Error(result.error || 'Failed to load sectors');
      }

      const serverData = result.data;
      const availableStocksList = []; // 🔄 不去重，使用数组直接收集

      // 遍历所有板块，收集股票（允许重复）
      ['predefined', 'custom'].forEach(type => {
        if (serverData[type]) {
          Object.keys(serverData[type]).forEach(sectorName => {
            const sectorData = serverData[type][sectorName];
            if (sectorData.stocks && Array.isArray(sectorData.stocks)) {
              sectorData.stocks.forEach(stock => {
                if (stock.symbol) {
                  // 🔄 直接添加，不检查重复
                  availableStocksList.push({
                    symbol: stock.symbol,
                    name: stock.name || stock.symbol,
                    sector: stock.sector || sectorName // 保留原始sector信息
                  });
                }
              });
            }
          });
        }
      });

      console.log('[EnhancedHeatmap] 从服务器加载了', availableStocksList.length, '只股票');
      setAvailableStocks(availableStocksList);
      return availableStocksList;
    } catch (error) {
      console.error('[EnhancedHeatmap] 加载股票列表失败:', error);
      // 降级：如果服务器加载失败，使用空数组
      setAvailableStocks([]);
      return [];
    }
  }, []);

  // 缓存工具函数
  const saveToCache = useCallback((data) => {
    try {
      const cacheData = {
        data,
        timestamp: Date.now(),
        version: CACHE_VERSION
      };
      localStorage.setItem(CACHE_KEY, JSON.stringify(cacheData));
      console.log(`缓存已保存: ${Object.keys(data).length} 只股票, 版本 ${CACHE_VERSION}`);
    } catch (error) {
      console.error('保存缓存失败:', error);
    }
  }, [CACHE_KEY, CACHE_VERSION]);

  const loadFromCache = useCallback(() => {
    try {
      const cachedItem = localStorage.getItem(CACHE_KEY);
      if (!cachedItem) {
        console.log('未找到缓存数据');
        return null;
      }

      const cached = JSON.parse(cachedItem);

      // 检查缓存版本
      if (cached.version !== CACHE_VERSION) {
        console.log(`缓存版本不匹配 (${cached.version} vs ${CACHE_VERSION})，清除旧缓存`);
        localStorage.removeItem(CACHE_KEY);
        return null;
      }

      // 检查缓存是否过期
      const now = Date.now();
      const isExpired = (now - cached.timestamp) > CACHE_TTL;

      if (isExpired) {
        console.log(`缓存已过期 (${Math.floor((now - cached.timestamp) / 60000)} 分钟前)`);
        localStorage.removeItem(CACHE_KEY);
        return null;
      }

      const ageMinutes = Math.floor((now - cached.timestamp) / 60000);
      console.log(`使用缓存数据: ${Object.keys(cached.data).length} 只股票, ${ageMinutes} 分钟前`);

      return {
        data: cached.data,
        timestamp: cached.timestamp,
        ageMinutes
      };
    } catch (error) {
      console.error('读取缓存失败:', error);
      localStorage.removeItem(CACHE_KEY);
      return null;
    }
  }, [CACHE_KEY, CACHE_TTL, CACHE_VERSION]);

  const clearCache = useCallback(() => {
    try {
      localStorage.removeItem(CACHE_KEY);
      console.log('缓存已清除');
      setCacheInfo({ used: false, timestamp: null, count: 0 });
    } catch (error) {
      console.error('清除缓存失败:', error);
    }
  }, [CACHE_KEY]);

  const sectorOptions = [
    { value: 'AI医疗', label: 'AI医疗', color: '#FF6B6B' },
    { value: 'AI眼镜', label: 'AI眼镜', color: '#4ECDC4' },
    { value: 'AI软件', label: 'AI软件', color: '#45B7D1' },
    { value: 'ARK投资', label: 'ARK投资', color: '#96CEB4' },
    { value: '以太坊', label: '以太坊', color: '#FECA57' },
    { value: '数据中心', label: '数据中心', color: '#FFA502' },
    { value: '加密货币', label: '加密货币', color: '#DDA0DD' },
    { value: '区块链', label: '区块链', color: '#B19CD9' },
    { value: '区块链概念', label: '区块链概念', color: '#9C27B0' }, // 🔄 新增：自定义板块
    { value: '大科技', label: '大科技', color: '#87CEEB' },
    { value: '智能驾驶', label: '智能驾驶', color: '#FFD93D' },
    { value: '机器人', label: '机器人', color: '#FF9F43' },
    { value: '核电能源', label: '核电能源', color: '#EE5A52' },
    { value: '稳定币', label: '稳定币', color: '#0FB9B1' },
    { value: '英伟达', label: '英伟达', color: '#3742FA' }
  ];

  // 处理股票数据重组织的函数
  const processStockData = (rawApiData, stocksList = availableStocks) => {
    const sectorData = {};
    const allSymbols = [];

    // 🔄 按板块分组availableStocks数据（从服务器动态加载）
    stocksList.forEach(stock => {
      const sectorName = stock.sector;

      // ✅ 移除了localStorage删除检查：服务器API已过滤deleted板块
      // 前端不再需要重复检查，避免因localStorage残留数据导致的显示问题

      // 查找对应的板块配置
      const sectorConfig = sectorOptions.find(option => option.value === sectorName);

      // 修复：即使没有预定义配置也要包含股票，使用默认配置
      const finalSectorConfig = sectorConfig || {
        label: sectorName || '未分类板块',
        value: sectorName || 'uncategorized',
        color: '#808080' // 默认灰色
      };

      // 初始化板块数据结构（确保所有股票都被包含）
      if (!sectorData[sectorName]) {
        sectorData[sectorName] = {
          name: finalSectorConfig.label,
          code: sectorName,
          color: finalSectorConfig.color,
          stocks: []
        };
      }

      // 添加股票到对应板块（合并API数据）
      const apiData = rawApiData[stock.symbol] || {};
      const currentPrice = apiData.price || 0;
      const openPrice = apiData.openPrice || currentPrice; // 🏁 使用开盘价作为基准
      
      // 保存开盘价（用于计算总涨跌幅）- 每天9:30开盘时所有股票都是0%
      if (openPrice > 0 && !initialPricesRef.current[stock.symbol]) {
        initialPricesRef.current[stock.symbol] = openPrice;
        console.log(`🏁 ${stock.symbol} 开盘价: $${openPrice.toFixed(2)}`);
      }
      
      sectorData[sectorName].stocks.push({
        symbol: stock.symbol,
        name: stock.name,
        sector: sectorName,
        price: currentPrice,
        change: apiData.changePercent || 0, // 已经是相对于开盘价的涨跌幅
        marketCap: apiData.marketCap || null,
        openPrice: openPrice, // 保存开盘价
        isStale: apiData.isStale || false,
        isPlaceholder: apiData.isPlaceholder || false,
        isCached: apiData.isCached || false
      });

      // 收集所有股票代码
      if (stock.symbol) {
        allSymbols.push(stock.symbol);
      }
    });

    // 🔄 已移除：不再从DataContext加载自定义板块
    // 现在所有板块数据（包括自定义板块）都从服务器API加载（通过availableStocks）
    /* 
    // 添加自定义板块数据
    try {
      const customSectors = getCustomSectors();
      console.log('集成自定义板块到热力图:', customSectors);

      customSectors.forEach(customSectorInfo => {
        const sectorName = customSectorInfo.name;
        const sectorKey = customSectorInfo.key;

        // 获取自定义板块的股票数据
        const customStockData = getCustomSectorData(sectorName);

        if (customStockData && customStockData.length > 0) {
          console.log(`添加自定义板块: ${sectorName}, 包含 ${customStockData.length} 只股票`);

          // 为自定义板块分配颜色
          const customColor = '#9C27B0'; // 紫色表示自定义板块

          sectorData[sectorKey] = {
            name: sectorName,
            code: sectorKey,
            color: customColor,
            stocks: []
          };

          customStockData.forEach(stock => {
            const apiData = rawApiData[stock.symbol] || {};
            sectorData[sectorKey].stocks.push({
              symbol: stock.symbol,
              name: stock.name,
              sector: sectorName,
              price: apiData.price || stock.price || 0,
              change: apiData.changePercent || stock.change || 0,
              marketCap: apiData.marketCap || null,
              isStale: apiData.isStale || false,
              isPlaceholder: apiData.isPlaceholder || false,
              isCached: apiData.isCached || false,
              isCustom: true // 标记为自定义板块股票
            });

            if (stock.symbol && !allSymbols.includes(stock.symbol)) {
              allSymbols.push(stock.symbol);
            }
          });
        }
      });
    } catch (error) {
      console.error('集成自定义板块失败:', error);
    }
    */

    // 🔄 已移除：不再强制移动股票到大科技板块
    // 现在完全依赖服务器数据中的板块分配
    /*
    // 将指定股票移动到大科技板块
    const targetTechStocks = [
        "ORCL", "AAPL", "TSLA", "MSFT", "NFLX",
        "GOOG", "CRM", "GOOGL", "ASML", "NVDA",
        "BABA", "AMZN", "AVGO", "META", "AMD",
        "ADBE", "CSCO", "QCOM", "DIS", "TSM",
        "INTC", "MU", "PLTR"
    ];
    const bigTechSectorKey = '大科技';

    // 确保大科技板块存在
    if (!sectorData[bigTechSectorKey]) {
      const techSectorConfig = sectorOptions.find(option => option.value === bigTechSectorKey);
      if (techSectorConfig) {
        sectorData[bigTechSectorKey] = {
          name: techSectorConfig.label,
          code: bigTechSectorKey,
          color: techSectorConfig.color,
          stocks: []
        };
      }
    }

    // 收集所有目标股票并移动到大科技板块
    const collectedStocks = [];
    const stocksToMove = new Set();

    // 从所有板块中找到目标股票
    Object.keys(sectorData).forEach(sectorKey => {
      sectorData[sectorKey].stocks.forEach(stock => {
        if (targetTechStocks.includes(stock.symbol)) {
          if (!stocksToMove.has(stock.symbol)) {
            collectedStocks.push(stock);
            stocksToMove.add(stock.symbol);
          }
        }
      });
    });

    // 从非大科技板块中移除这些股票
    Object.keys(sectorData).forEach(sectorKey => {
      if (sectorKey !== bigTechSectorKey) {
        sectorData[sectorKey].stocks = sectorData[sectorKey].stocks.filter(stock =>
          !targetTechStocks.includes(stock.symbol)
        );
      }
    });

    // 将收集到的股票添加到大科技板块（去重）
    if (sectorData[bigTechSectorKey]) {
      // 保留大科技板块中非目标股票，然后添加收集的目标股票
      const existingNonTargetStocks = sectorData[bigTechSectorKey].stocks.filter(stock =>
        !targetTechStocks.includes(stock.symbol)
      );
      // 合并非目标股票和收集到的目标股票，避免重复
      const allTargetSymbols = new Set(collectedStocks.map(s => s.symbol));
      const uniqueCollectedStocks = collectedStocks.filter((stock, index, arr) =>
        arr.findIndex(s => s.symbol === stock.symbol) === index
      );
      sectorData[bigTechSectorKey].stocks = [...existingNonTargetStocks, ...uniqueCollectedStocks];
    }

    console.log(`股票重新分组完成: 已将 ${collectedStocks.length} 只目标股票移动到大科技板块`);
    console.log(`大科技板块重组后股票数量: ${sectorData[bigTechSectorKey]?.stocks?.length || 0}`);
    */

    return sectorData;
  };

  // 使用双数据源加载股票数据
  const loadStockData = useCallback(async () => {
    // 防止并发调用
    if (loadingRef.current) {
      console.log('已有加载进程正在运行，跳过此次调用');
      return;
    }

    loadingRef.current = true;
    setError(null);

    // 性能监控：记录开始时间
    const performanceStart = performance.now();
    console.log(`⏱️ 性能监控：开始加载时间 ${new Date().toLocaleTimeString()}`);

    try {
      // 🔄 先加载可用股票列表（如果还没加载）
      let stocksList = availableStocks || []; // 防止undefined
      if (stocksList.length === 0) {
        stocksList = await loadAvailableStocksFromServer() || []; // 防止返回undefined
      }

      // 收集所有股票代码
      const allSymbols = stocksList.map(stock => stock.symbol).filter(Boolean);

      console.log(`开始加载 ${allSymbols.length} 只股票的数据...`);

      // 优先尝试从缓存加载
      const cachedResult = loadFromCache();

      let allMarketCapData = {};
      let usingCache = false;

      if (cachedResult) {
        allMarketCapData = cachedResult.data;
        usingCache = true;

        // 设置缓存信息
        setCacheInfo({
          used: true,
          timestamp: cachedResult.timestamp,
          count: Object.keys(allMarketCapData).length
        });

        console.log(`从缓存加载了 ${Object.keys(allMarketCapData).length} 只股票数据，缓存时间: ${cachedResult.ageMinutes} 分钟前`);

        // 立即使用缓存数据更新界面
        setMarketCapData(allMarketCapData);

        // 直接跳转到数据处理阶段
        const combinedData = {};
        allSymbols.forEach(symbol => {
          const marketCap = allMarketCapData[symbol] || {};
          const realtime = realtimeData[symbol] || {};

          // 🔧 确保市值数据有合理的默认值（避免方块变得极小）
          const validMarketCap = (marketCap.marketCap && marketCap.marketCap > 0) 
            ? marketCap.marketCap 
            : 5000000000; // 默认50亿市值

          combinedData[symbol] = {
            symbol,
            marketCap: validMarketCap,
            name: marketCap.name || symbol,
            price: realtime.price || marketCap.price || 0,
            changePercent: realtime.changePercent || marketCap.changePercent || 0,  // ✅ 修正：使用 changePercent 而不是 change
            isStale: !realtime.price,
            isPlaceholder: false,
            isCached: true
          };
        });

        // 处理数据重组织
        const processedData = processStockData(combinedData, stocksList);

        if (Object.keys(processedData).length > 0) {
          setAllData(processedData);
          setLastUpdateTime(new Date());
          setLoading(false);
          console.log(`缓存数据加载完成: ${Object.keys(processedData).length} 个板块数据已显示`);

          loadingRef.current = false;
          return allMarketCapData;
        }
      }

      // 如果没有缓存或缓存无效，则正常加载数据
      console.log('未使用缓存，开始从API加载数据...');
      setCacheInfo({ used: false, timestamp: null, count: 0 });

      // 🚀 一次性加载所有股票（不按板块循环）
      console.log(`\n🚀 开始一次性加载所有 ${allSymbols.length} 只股票...`);
      
      const BATCH_SIZE = 500; // 批次大小
      
      // 将所有股票分批（如果总数超过批次大小）
      const batches = [];
      for (let i = 0; i < allSymbols.length; i += BATCH_SIZE) {
        batches.push(allSymbols.slice(i, i + BATCH_SIZE));
      }
      
      console.log(`📦 分为 ${batches.length} 批次，每批最多 ${BATCH_SIZE} 只股票`);
      
      // 并行加载所有批次（提速）
      try {
        const batchPromises = batches.map(async (batch, index) => {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 30000); // 30秒超时
          
          console.log(`📡 发送批次 ${index + 1}/${batches.length}，包含 ${batch.length} 只股票...`);
          
          try {
            const response = await fetch(`${getApiUrl()}/stocks/batch`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ symbols: batch }),
              signal: controller.signal
            });
            
            clearTimeout(timeoutId);
            
            if (!response.ok) {
              console.error(`❌ 批次 ${index + 1} 失败:`, response.statusText);
              return {};
            }
            
            const result = await response.json();
            
            if (result.success && result.data) {
              console.log(`✅ 批次 ${index + 1}/${batches.length} 完成，获取到 ${Object.keys(result.data).length} 只股票`);
              return result.data;
            }
            
            return {};
          } catch (error) {
            clearTimeout(timeoutId);
            if (error.name === 'AbortError') {
              console.error(`⏰ 批次 ${index + 1} 超时`);
            } else {
              console.error(`❌ 批次 ${index + 1} 错误:`, error.message);
            }
            return {};
          }
        });
        
        // 等待所有批次完成
        const results = await Promise.all(batchPromises);
        
        // 合并所有批次的数据
        results.forEach(batchData => {
          Object.assign(allMarketCapData, batchData);
        });
        
        console.log(`✅ 所有批次加载完成，共获取到 ${Object.keys(allMarketCapData).length} 只股票的数据`);
      } catch (error) {
        console.error('❌ 批次加载过程发生错误:', error);
      }
      
      setMarketCapData(allMarketCapData);

      // 性能监控：记录总耗时
      const totalTime = (performance.now() - performanceStart) / 1000;
      console.log(`⏱️ 性能监控：总加载时间 ${totalTime.toFixed(2)} 秒 (完成时间 ${new Date().toLocaleTimeString()})`);

      // 组合市值数据和实时数据
      const combinedData = {};
      allSymbols.forEach(symbol => {
        const marketCap = allMarketCapData[symbol] || {};
        const realtime = realtimeData[symbol] || {};

        // 🔧 确保市值数据有合理的默认值（避免方块变得极小）
        const validMarketCap = (marketCap.marketCap && marketCap.marketCap > 0) 
          ? marketCap.marketCap 
          : 5000000000; // 默认50亿市值

        combinedData[symbol] = {
          symbol,
          marketCap: validMarketCap,
          name: marketCap.name || symbol,
          price: realtime.price || marketCap.price || 0,
          changePercent: realtime.changePercent || marketCap.changePercent || 0,  // ✅ 修正：使用 changePercent 而不是 change
          isStale: !realtime.price,
          isPlaceholder: false
        };
      });
      console.log('组合后的数据:', Object.keys(combinedData).length, '只股票');

      // 🐛 调试：检查数据匹配情况和市值
      const sample = Object.values(combinedData).slice(0, 5);
      console.log('🔍 combinedData示例（前5个）:', sample);
      console.log('🔍 市值数据:', sample.map(s => ({ symbol: s.symbol, marketCap: s.marketCap, price: s.price })));
      
      // 🔧 统计市值数据有效性
      const totalStocks = Object.keys(combinedData).length;
      const validMarketCapCount = Object.values(combinedData).filter(s => s.marketCap > 0 && s.marketCap !== 5000000000).length;
      const defaultMarketCapCount = Object.values(combinedData).filter(s => s.marketCap === 5000000000).length;
      console.log(`📊 市值数据统计: 总计${totalStocks}只, 有效${validMarketCapCount}只, 使用默认值${defaultMarketCapCount}只`);
      console.log('🔍 stocksList示例（前3个）:', stocksList.slice(0, 3));
      console.log('🔍 stocksList总数:', stocksList.length);
      
      // 处理数据重组织（传入stocksList而不是依赖状态）
      const processedData = processStockData(combinedData, stocksList);
      
      console.log('🔍 processedData板块数量:', Object.keys(processedData).length);
      console.log('🔍 processedData板块列表:', Object.keys(processedData));

      // 统计数据质量
      let updatedCount = 0;
      let staleCount = 0;
      let placeholderCount = 0;

      Object.keys(processedData).forEach(sectorKey => {
        processedData[sectorKey].stocks.forEach(stock => {
          if (stock.isStale) {
            staleCount++;
          } else if (stock.isPlaceholder) {
            placeholderCount++;
          } else {
            updatedCount++;
          }
        });
      });

      console.log(`数据获取统计: 新鲜${updatedCount} | 过期缓存${staleCount} | 占位${placeholderCount}/${allSymbols.length}`);

      // 设置提示信息
      if (staleCount > 0) {
        setError(`部分数据来自缓存 (${staleCount}/${allSymbols.length})`);
      } else if (placeholderCount > 0) {
        setError(`部分股票无数据 (${placeholderCount}/${allSymbols.length})`);
      }

      // 确保有数据才设置
      if (Object.keys(processedData).length > 0) {
        setAllData(processedData);
        setLastUpdateTime(new Date());
        setLoading(false);
        console.log(`🎯 最终加载完成: ${Object.keys(processedData).length} 个板块数据已显示`);
        console.log(`🐛 [allData设置后] Object.keys(allData).length应该为 ${Object.keys(processedData).length}`);

        // 如果是新加载的数据（非缓存），则保存到缓存
        if (!usingCache && Object.keys(allMarketCapData).length > 0) {
          saveToCache(allMarketCapData);
          setCacheInfo({
            used: false,
            timestamp: Date.now(),
            count: Object.keys(allMarketCapData).length
          });
        }
      } else {
        console.error('没有加载到任何板块数据');
        setError('无法加载股票数据');
        setLoading(false);
      }

      // 返回获取的数据，让调用者能够立即使用
      return allMarketCapData;
    } catch (error) {
      console.error('加载API数据失败:', error);
      setError(`数据加载失败: ${error.message}`);
      setLoading(false);
      throw error;
    } finally {
      loadingRef.current = false; // 重置加载标志
    }
  }, [realtimeData, loadFromCache, saveToCache, availableStocks, loadAvailableStocksFromServer]); // 🔄 添加availableStocks和loadAvailableStocksFromServer到依赖项



  // 处理实时更新队列 - 直接使用WebSocket的changePercent
  const processUpdateQueue = useCallback(() => {
    if (updateQueueRef.current.length === 0) return;

    const updates = updateQueueRef.current.splice(0, updateQueueRef.current.length);
    const newRealtimeData = { ...realtimeDataRef.current }; // 🔧 使用ref，避免闭包陷阱

    updates.forEach(update => {
      const currentPrice = update.price;
      const symbol = update.symbol;
      
      // ✅ 直接使用WebSocket发送的changePercent（后端已计算好）
      const changePercent = update.changePercent;
      
      if (changePercent === undefined || changePercent === null) {
        console.warn(`⚠️ ${symbol} 没有changePercent数据，跳过更新`);
        return;
      }

      newRealtimeData[update.symbol] = {
        price: currentPrice,
        changePercent: changePercent, // ✅ 使用后端计算的涨跌幅
        volume: update.volume,
        timestamp: update.timestamp
      };
    });

    setRealtimeData(newRealtimeData);
    realtimeDataRef.current = newRealtimeData; // 🔧 同步更新ref，避免闭包陷阱
    setLastUpdateTime(new Date());
    
    // 🐛 调试：检查NVDA数据
    if (newRealtimeData['NVDA']) {
      console.log('🐛 [processUpdateQueue] NVDA实时数据已更新:', {
        price: newRealtimeData['NVDA'].price,
        changePercent: newRealtimeData['NVDA'].changePercent,
        timestamp: newRealtimeData['NVDA'].timestamp
      });
    }
  }, [loading]); // 🔧 只依赖loading，不依赖updateRealtimeStocks避免循环依赖

  // 使用 RequestAnimationFrame 处理更新
  useEffect(() => {
    const animate = () => {
      processUpdateQueue();
      rafIdRef.current = requestAnimationFrame(animate);
    };

    rafIdRef.current = requestAnimationFrame(animate);

    return () => {
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current);
      }
    };
  }, [processUpdateQueue]);

  // 刷新数据
  const refreshData = () => {
    loadStockData();
  };


  // 获取颜色函数 - 使用精确的-3%到+3%色阶映射
  const getStockColor = (change) => {
    return getStockColorHex(change);
  };

  // 获取文字颜色
  // 🔧 根据背景色亮度智能选择文字颜色
  const getTextColor = (change) => {
    // 获取背景色的RGB值
    const bgColor = getStockColorHex(change);
    const rgb = bgColor.match(/\w\w/g).map(hex => parseInt(hex, 16));
    
    // 计算相对亮度（YIQ公式）
    const brightness = (rgb[0] * 299 + rgb[1] * 587 + rgb[2] * 114) / 1000;
    
    // 亮度<128用白色文字，>=128用黑色文字
    return brightness < 128 ? '#FFFFFF' : '#000000';
  };

  // 智能市值计算函数 - 优先使用真实市值数据
  const calculateMarketCap = (stock) => {
    // 优先使用从 Yahoo Finance 获取的真实市值
    if (marketCapData[stock.symbol] && marketCapData[stock.symbol].marketCap) {
      return marketCapData[stock.symbol].marketCap;
    }
    // 已知大公司的实际市值（亿美元）
    const knownMarketCaps = {
      'AAPL': 300000000,    // 苹果 ~3万亿美元
      'MSFT': 280000000,    // 微软 ~2.8万亿美元
      'GOOGL': 180000000,   // 谷歌 ~1.8万亿美元
      'AMZN': 150000000,    // 亚马逊 ~1.5万亿美元
      'NVDA': 220000000,    // 英伟达 ~2.2万亿美元
      'TSLA': 80000000,     // 特斯拉 ~8000亿美元
      'META': 120000000,    // Meta ~1.2万亿美元
      'NFLX': 20000000,     // Netflix ~200亿美元
      'AMD': 25000000,      // AMD ~250亿美元
      'INTC': 18000000,     // 英特尔 ~180亿美元
      'CRM': 25000000,      // Salesforce ~250亿美元
      'ORCL': 35000000,     // Oracle ~350亿美元
      'ADBE': 22000000,     // Adobe ~220亿美元
      'PYPL': 7000000,      // PayPal ~70亿美元
      'ZOOM': 2000000,      // Zoom ~20亿美元
      'UBER': 15000000,     // Uber ~150亿美元
      'LYFT': 500000,       // Lyft ~5亿美元
      'SNAP': 2500000,      // Snapchat ~25亿美元
      'TWTR': 4000000,      // Twitter ~40亿美元
      'PINS': 2000000,      // Pinterest ~20亿美元
    };

    // 板块市值倍数
    const sectorMultipliers = {
      'AI医疗': 2.0,
      'AI眼镜': 1.5,
      'AI软件': 2.5,
      'ARK投资': 1.8,
      '以太坊': 3.0,
      '数据中心': 2.2,
      '加密货币': 2.8,
      '区块链': 2.5,
      '大科技': 3.2,
      '智能驾驶': 2.0,
      '机器人': 1.8,
      '核电能源': 1.6,
      '稳定币': 1.2,
      '英伟达': 3.5
    };

    // 如果是已知大公司，直接返回
    if (knownMarketCaps[stock.symbol]) {
      return knownMarketCaps[stock.symbol];
    }

    // 基于价格的智能估算
    const price = stock.price || 0;
    const sectorMultiplier = sectorMultipliers[stock.sector] || 1.0;

    let estimatedMarketCap;

    if (price > 500) {
      // 高价股通常是成熟大公司
      estimatedMarketCap = price * 50000000 * sectorMultiplier;
    } else if (price > 200) {
      // 中高价股
      estimatedMarketCap = price * 30000000 * sectorMultiplier;
    } else if (price > 100) {
      // 中价股
      estimatedMarketCap = price * 20000000 * sectorMultiplier;
    } else if (price > 50) {
      // 中低价股
      estimatedMarketCap = price * 15000000 * sectorMultiplier;
    } else if (price > 10) {
      // 低价股
      estimatedMarketCap = price * 8000000 * sectorMultiplier;
    } else {
      // 超低价股或penny stock
      estimatedMarketCap = Math.max(price * 2000000 * sectorMultiplier, 100000);
    }

    // 根据涨跌幅调整市值（活跃度指标）
    const change = Math.abs(stock.change || 0);
    if (change > 5) {
      estimatedMarketCap *= 1.3; // 高波动性通常意味着更大的关注度
    } else if (change > 2) {
      estimatedMarketCap *= 1.1;
    }

    // 确保最小市值，避免显示过小
    return Math.max(estimatedMarketCap, 500000);
  };

  // 渲染热力图 - 重构版使用D3数据绑定
  const renderHeatmap = useCallback(() => {
    console.log('🎬 [renderHeatmap] 开始执行:', {
      currentView,
      selectedSector,
      hasHeatmapRef: !!heatmapRef.current,
      dataKeys: Object.keys(allData).length
    });
    
    if (!heatmapRef.current || Object.keys(allData).length === 0) {
      console.warn('[renderHeatmap] 跳过渲染:', !heatmapRef.current ? 'heatmapRef不存在' : 'allData为空');
      return;
    }

    const container = heatmapRef.current;
    const width = container.clientWidth;
    const height = Math.max(container.clientHeight || 800, 600);
    
    if (width === 0 || height === 0) {
      const maxRetries = 5; // 最多重试5次
      const retryCount = renderRetryCountRef.current;
      
      if (retryCount < maxRetries) {
        const delay = 50 * Math.pow(2, retryCount); // 递增延迟: 50ms, 100ms, 200ms, 400ms, 800ms
        console.warn(`[renderHeatmap] 容器尺寸为0（${width}x${height}），第${retryCount + 1}/${maxRetries}次重试，延迟${delay}ms...`);
        
        renderRetryCountRef.current = retryCount + 1;
        setTimeout(() => {
          console.log(`[renderHeatmap] 执行第${retryCount + 1}次重试渲染...`);
          renderHeatmap();
        }, delay);
      } else {
        console.error('[renderHeatmap] 已达最大重试次数，容器尺寸仍为0，放弃渲染');
        renderRetryCountRef.current = 0; // 重置计数器
      }
      return;
    }
    
    // 🔧 渲染成功，重置重试计数器
    renderRetryCountRef.current = 0;

    // 🔧 重构：保留SVG容器，仅清除内容
    let svg = d3.select(container).select('svg.heatmap-svg');
    if (svg.empty()) {
      svg = d3.select(container)
        .append('svg')
        .attr('class', 'heatmap-svg')
        .attr('width', width)
        .attr('height', height);
    } else {
      svg.attr('width', width).attr('height', height);
      // 🔧 清除SVG内所有元素，确保从头开始渲染
      svg.selectAll('*').remove();
    }

    // 确保移除所有可能的tooltip
    d3.selectAll('.enhanced-heatmap-tooltip').remove();
    d3.selectAll('.sector-detail-tooltip').remove();
    d3.selectAll('.heatmap-tooltip').remove();

    if (currentView === 'sector-detail' && selectedSector) {
      console.log('🎯 [renderHeatmap] 切换到板块详细视图:', selectedSector);
      renderSectorDetail(selectedSector);
      return;
    }
    
    console.log('🎯 [renderHeatmap] 渲染组合视图（全部板块）');

    // 准备数据 - 结合市值数据和实时行情数据
    const nestedData = Object.entries(allData)
      .filter(([sectorCode, sectorInfo]) => {
        // 确保板块有股票数据
        const hasValidStocks = sectorInfo.stocks && sectorInfo.stocks.length > 0;
        console.log(`板块 ${sectorInfo.name} (${sectorCode}): ${hasValidStocks ? sectorInfo.stocks.length + '只股票' : '无股票数据'}`);
        return hasValidStocks;
      })
      .map(([sectorCode, sectorInfo]) => {
        const processedStocks = sectorInfo.stocks.map(stock => {
          // 🔧 使用ref获取实时数据，确保始终读取最新值
          const realtimeInfo = realtimeDataRef.current[stock.symbol] || {};

          // 使用实时数据更新价格和涨跌幅（用于颜色）
          const currentChange = realtimeInfo.changePercent !== undefined ?
                               realtimeInfo.changePercent : (stock.change || 0);
          const currentPrice = realtimeInfo.price || stock.price || 0;

          // 获取市值数据（用于大小）- 增强fallback机制
          const marketCapInfo = marketCapData[stock.symbol] || {};
          let computedMarketCap;

          if (marketCapInfo.marketCap && marketCapInfo.marketCap > 0) {
            // 优先使用API市值数据
            computedMarketCap = marketCapInfo.marketCap;
          } else if (stock.marketCap && stock.marketCap > 0) {
            // 使用股票自带市值数据
            computedMarketCap = stock.marketCap;
          } else {
            // 使用calculateMarketCap函数计算
            computedMarketCap = calculateMarketCap(stock);
          }

          // 如果所有方式都失败，使用基于板块的默认值
          if (!computedMarketCap || computedMarketCap <= 0 || isNaN(computedMarketCap)) {
            const defaultMarketCapBySector = {
              'technology': 5000000000,      // 科技股默认50亿
              'banking': 3000000000,         // 银行股默认30亿
              'healthcare': 2000000000,      // 医疗股默认20亿
              'energy': 1500000000,          // 能源股默认15亿
              'consumer': 1000000000,        // 消费股默认10亿
              'industrials': 800000000,      // 工业股默认8亿
              'materials': 600000000,        // 材料股默认6亿
              'utilities': 500000000,        // 公用事业默认5亿
              'finance': 400000000,          // 金融股默认4亿
              'default': 200000000           // 其他板块默认2亿
            };

            const sectorKey = stock.sector?.toLowerCase() || 'default';
            computedMarketCap = defaultMarketCapBySector[sectorKey] || defaultMarketCapBySector.default;
          }

          // 添加预防性日志监控NaN值
          if (isNaN(computedMarketCap)) {
            console.warn(`[NaN Detection] 股票 ${stock.symbol} 市值计算结果为NaN，使用默认值100000`, {
              symbol: stock.symbol,
              marketCapInfo: marketCapInfo.marketCap,
              stockMarketCap: stock.marketCap,
              calculatedValue: computedMarketCap
            });
          }

          // 添加NaN检查，确保总是返回有效数值，防止股票在热力图中消失
          const currentMarketCap = isNaN(computedMarketCap) ? 100000 : computedMarketCap;

          return {
            ...stock,
            sector: sectorInfo.name,
            sectorCode: sectorCode,
            price: currentPrice,
            change: currentChange, // 实时涨跌幅，决定颜色
            marketCap: Math.max(currentMarketCap, 100000) // 降低最小市值门槛，确保小板块也能显示
          };
        });

        const sectorTotalMarketCap = processedStocks.reduce((sum, stock) => sum + stock.marketCap, 0);
        console.log(`板块 ${sectorInfo.name}: ${processedStocks.length}只股票, 总市值: ${(sectorTotalMarketCap / 1e8).toFixed(1)}亿`);

        return {
          name: sectorInfo.name,
          code: sectorCode,
          color: sectorInfo.color,
          children: processedStocks,
          totalMarketCap: sectorTotalMarketCap
        };
      })
      .filter(sector => sector.children.length > 0); // 再次过滤确保有有效股票

    // 创建层次结构
    console.log(`准备创建TreeMap: ${nestedData.length}个板块`);
    nestedData.forEach(sector => {
      console.log(`- ${sector.name}: ${sector.children.length}只股票`);
    });

    const root = d3.hierarchy({
      name: '全部板块',
      children: nestedData
    })
    .sum(d => d.marketCap || 2000000) // 增加默认市值确保显示
    .sort((a, b) => b.value - a.value);

    console.log(`TreeMap层次结构创建完成: ${root.children.length}个板块, ${root.leaves().length}只股票`);

    // 实施板块面积平衡机制 - 防止单一板块过度主导视觉空间
    const MAX_SECTOR_RATIO = 0.35; // 放宽限制，允许板块占用35%空间，确保更多板块可见
    const totalValue = root.value;

    root.children.forEach(sector => {
      const ratio = sector.value / totalValue;
      console.log(`板块 ${sector.data.name}: ${(ratio * 100).toFixed(1)}% (${(sector.value / 1e8).toFixed(1)}亿) - ${sector.children?.length || 0}只股票`);
    });

    // 识别超限板块并重新平衡
    const oversizedSectors = root.children.filter(sector =>
      (sector.value / totalValue) > MAX_SECTOR_RATIO
    );

    if (oversizedSectors.length > 0) {

      // 计算需要重分配的总价值
      let totalExcess = 0;
      const normalSectors = root.children.filter(sector =>
        (sector.value / totalValue) <= MAX_SECTOR_RATIO
      );

      oversizedSectors.forEach(sector => {
        const currentRatio = sector.value / totalValue;
        const excess = sector.value - (totalValue * MAX_SECTOR_RATIO);
        totalExcess += excess;

        console.log(`板块 ${sector.data.name} 从 ${(currentRatio * 100).toFixed(1)}% 调整到 ${(MAX_SECTOR_RATIO * 100).toFixed(1)}%`);

        // 调整超限板块的值
        sector.value = totalValue * MAX_SECTOR_RATIO;

        // 按比例调整子节点
        const adjustmentFactor = MAX_SECTOR_RATIO / currentRatio;
        sector.children.forEach(stock => {
          stock.value = stock.value * adjustmentFactor;
        });
      });

      // 将多余价值按比例分配给正常板块
      if (normalSectors.length > 0 && totalExcess > 0) {
        const normalTotalValue = normalSectors.reduce((sum, sector) => sum + sector.value, 0);

        normalSectors.forEach(sector => {
          const distributionRatio = sector.value / normalTotalValue;
          const bonus = totalExcess * distributionRatio;
          const newValue = sector.value + bonus;
          const boostFactor = newValue / sector.value;

          console.log(`板块 ${sector.data.name} 获得 ${(bonus / 1e8).toFixed(1)}亿 补偿，从 ${((sector.value / totalValue) * 100).toFixed(1)}% 提升到 ${((newValue / totalValue) * 100).toFixed(1)}%`);

          sector.value = newValue;

          // 按比例提升子节点
          sector.children.forEach(stock => {
            stock.value = stock.value * boostFactor;
          });
        });
      }

      root.children.forEach(sector => {
        const ratio = sector.value / totalValue;
        console.log(`最终分布 - ${sector.data.name}: ${(ratio * 100).toFixed(1)}%`);
      });
    }

    // 创建treemap布局 - 优化参数确保更多板块可见
    const treemap = d3.treemap()
      .size([width, height])
      .paddingOuter(3)  // 减少外边距，给更多板块空间
      .paddingInner(2)  // 减少内边距
      .paddingTop(20)   // 减少顶部边距
      .round(true)
      .tile(d3.treemapSquarify.ratio(1)); // 使用squarify算法优化矩形比例

    treemap(root);

    // 🔧 重构：创建或更新tooltip（使用单例模式）
    let tooltip = d3.select('body').select('.heatmap-tooltip');
    if (tooltip.empty()) {
      tooltip = d3.select('body').append('div')
        .attr('class', 'heatmap-tooltip')
        .style('position', 'absolute')
        .style('background', 'rgba(0, 0, 0, 0.9)')
        .style('color', 'white')
        .style('padding', '10px')
        .style('border-radius', '8px')
        .style('font-size', '12px')
        .style('pointer-events', 'none')
        .style('opacity', 0)
        .style('z-index', '10000')
        .style('box-shadow', '0 4px 6px rgba(0, 0, 0, 0.3)');
    }

    // 🔧 重构：使用数据绑定渲染板块
    console.log(`开始渲染 ${root.children.length} 个板块`);
    const visibleSectors = root.children.filter(d => {
      const width = d.x1 - d.x0;
      const height = d.y1 - d.y0;
      return width > 1 && height > 1;
    });
    console.log(`实际渲染 ${visibleSectors.length} 个板块`);

    // 🔧 数据绑定：板块组
    const sectorGroups = svg.selectAll('.sector-group')
      .data(visibleSectors, d => d.data.code); // 使用key function

    // Enter: 新板块
    const sectorEnter = sectorGroups.enter().append('g')
      .attr('class', 'sector-group')
      .style('cursor', 'pointer')
      .on('click', (event, d) => {
        setSelectedSector(d.data.code);
        setCurrentView('sector-detail');
      });

    // Enter: 添加板块背景
    sectorEnter.append('rect')
      .attr('class', 'sector-bg')
      .attr('fill', '#1a1d29')
      .attr('stroke', '#3A3E4E')
      .attr('stroke-width', 2)
      .attr('rx', 2)
      .attr('ry', 2);

    // Enter: 添加板块标签
    sectorEnter.append('text')
      .attr('class', 'sector-label')
      .attr('font-weight', 'bold')
      .attr('fill', '#9CA3AF')
      .style('text-shadow', '0 1px 2px rgba(0,0,0,0.5)')
      .style('pointer-events', 'none');

    // Update: 更新所有板块（包括新增和现有的）
    const sectorUpdate = sectorEnter.merge(sectorGroups);

    sectorUpdate.select('.sector-bg')
      .transition().duration(300)
      .attr('x', d => d.x0)
      .attr('y', d => d.y0)
      .attr('width', d => d.x1 - d.x0)
      .attr('height', d => d.y1 - d.y0);

    sectorUpdate.select('.sector-label')
      .transition().duration(300)
      .attr('x', d => d.x0 + 6)
      .attr('y', d => d.y0 + 18)
      .text(d => {
        const width = d.x1 - d.x0;
        return width < 80 ? (d.data.name.substring(0, 4)) : d.data.name;
      })
      .attr('font-size', d => {
        const width = d.x1 - d.x0;
        if (width < 60) return '10px';
        if (width < 100) return '12px';
        return '14px';
      });

    // Exit: 移除旧板块
    sectorGroups.exit()
      .transition().duration(300)
      .style('opacity', 0)
      .remove();

    // 🔧 数据绑定：股票单元格
    const leaves = svg.selectAll('.leaf')
      .data(root.leaves(), d => d.data.symbol || d.data.name); // 使用key function

    // Enter: 新股票
    const leafEnter = leaves.enter().append('g')
      .attr('class', 'leaf')
      .attr('data-symbol', d => d.data.symbol || d.data.name);

    // Enter: 添加矩形
    leafEnter.append('rect')
      .attr('class', 'leaf-rect')
      .attr('stroke', '#0F1217')
      .attr('stroke-width', 0.5)
      .style('cursor', 'pointer')
      .on('mouseover', function(event, d) {
        d3.select(this)
          .attr('stroke', '#4CAF50')
          .attr('stroke-width', 2);

        // 🔧 优先使用实时数据，回退到初始数据
        const symbol = d.data.symbol || d.data.name;
        const realtimeInfo = realtimeDataRef.current[symbol] || {};
        const displayPrice = realtimeInfo.price || d.data.price || 0;
        const displayChangePercent = realtimeInfo.changePercent !== undefined ? 
                                     realtimeInfo.changePercent : 
                                     (d.data.changePercent || d.data.change || 0);

        const changeColor = displayChangePercent > 0 ? '#4CAF50' : displayChangePercent < 0 ? '#F44336' : '#999';

        const tooltipPrice = (() => {
          if (displayPrice >= 100) return displayPrice.toFixed(1);
          return displayPrice.toFixed(2);
        })();
        
        tooltip
          .style('opacity', 1)
          .html(`
            <div style="font-weight: bold; margin-bottom: 5px;">${d.data.name}</div>
            <div>板块: ${d.data.sector}</div>
            <div>价格: $${tooltipPrice}</div>
            <div style="color: ${changeColor}; font-weight: bold;">
              涨跌: ${displayChangePercent >= 0 ? '+' : ''}${displayChangePercent.toFixed(2)}%
            </div>
          `);
      })
      .on('mousemove', function(event) {
        tooltip
          .style('left', (event.pageX + 10) + 'px')
          .style('top', (event.pageY - 10) + 'px');
      })
      .on('mouseout', function() {
        d3.select(this)
          .attr('stroke', '#0F1217')
          .attr('stroke-width', 0.5);
        tooltip.style('opacity', 0);
      });

    // Enter: 添加股票名称
    leafEnter.append('text')
      .attr('class', 'stock-name')
      .attr('x', 2)
      .attr('y', 12)
      .attr('font-weight', 'bold')
      .attr('fill', d => getTextColor(d.data.change)) // 🔧 根据背景色智能选择文字颜色
      .style('pointer-events', 'none');

    // Enter: 添加价格标签
    leafEnter.append('text')
      .attr('class', 'stock-price')
      .attr('x', 2)
      .attr('fill', d => getTextColor(d.data.change)) // 🔧 根据背景色智能选择文字颜色
      .style('pointer-events', 'none');

    // Enter: 添加涨跌幅标签
    leafEnter.append('text')
      .attr('class', 'stock-change')
      .attr('x', 2)
      .attr('fill', d => getTextColor(d.data.change)) // 🔧 根据背景色智能选择文字颜色
      .style('pointer-events', 'none');

    // Update: 更新所有股票（包括新增和现有的）
    const leafUpdate = leafEnter.merge(leaves);

    // Update: 位置和尺寸
    leafUpdate
      .transition().duration(300)
      .attr('transform', d => `translate(${d.x0},${d.y0})`);

    // Update: 矩形
    leafUpdate.select('.leaf-rect')
      .transition().duration(300)
      .attr('width', d => d.x1 - d.x0)
      .attr('height', d => d.y1 - d.y0)
      .attr('fill', d => getStockColor(d.data.change));

    // Update: 股票名称 🔧 优化：降低显示门槛，优先显示股票代码
    leafUpdate.select('.stock-name')
      .transition().duration(300)
      .text(d => {
        const width = d.x1 - d.x0;
        const height = d.y1 - d.y0;
        const symbol = d.data.symbol || d.data.name;
        
        // 🔧 降低门槛：只要宽度>30px 且高度>18px 就显示股票代码
        if (width > 60 && height > 30) {
          // 大方块：显示完整名称（根据宽度截断）
          const maxChars = Math.floor(width / 8);
          return d.data.name.length > maxChars ?
            d.data.name.substring(0, maxChars - 2) + '..' :
            d.data.name;
        } else if (width > 30 && height > 18) {
          // 中小方块：只显示股票代码（前4-6个字符）
          const maxChars = Math.min(6, Math.floor(width / 6));
          return symbol.substring(0, maxChars);
        }
        return ''; // 太小的方块不显示
      })
      .attr('font-size', d => {
        const width = d.x1 - d.x0;
        const height = d.y1 - d.y0;
        // 🔧 增大字体大小，最小9px
        if (width > 80 && height > 35) return '12px';
        if (width > 60 && height > 28) return '11px';
        if (width > 40 && height > 20) return '10px';
        return '9px';
      })
      .attr('fill', d => getTextColor(d.data.change));

    // Update: 价格 🔧 优化：降低显示门槛，增大字体
    leafUpdate.select('.stock-price')
      .transition().duration(300)
      .attr('y', d => {
        const height = d.y1 - d.y0;
        if (height > 45) return 26;
        if (height > 32) return 23;
        if (height > 22) return 19;
        return 15;
      })
      .text(d => {
        const width = d.x1 - d.x0;
        const height = d.y1 - d.y0;
        // 🔧 降低门槛：宽度>35px 且高度>18px 就显示价格
        if (width > 35 && height > 32) {
          const price = d.data.price || 0;
          // 根据价格大小决定显示格式
          if (price >= 1000) {
            return `$${(price/1000).toFixed(1)}k`;
          } else if (price >= 100) {
            return `$${price.toFixed(1)}`;
          } else {
            return `$${price.toFixed(2)}`;
          }
        }
        return '';
      })
      .attr('font-size', d => {
        const width = d.x1 - d.x0;
        const height = d.y1 - d.y0;
        // 🔧 增大字体，最小9px
        if (width > 80 && height > 45) return '11px';
        if (width > 60 && height > 35) return '10px';
        if (width > 45 && height > 25) return '9px';
        return '9px';
      })
      .attr('fill', d => getTextColor(d.data.change));

    // Update: 涨跌幅 🔧 优化：降低显示门槛，增大字体
    leafUpdate.select('.stock-change')
      .transition().duration(300)
      .attr('y', d => {
        const height = d.y1 - d.y0;
        if (height > 45) return 39;
        if (height > 32) return 34;
        if (height > 22) return 28;
        return 23;
      })
      .text(d => {
        const width = d.x1 - d.x0;
        const height = d.y1 - d.y0;
        // 🔧 降低门槛：宽度>35px 且高度>40px 就显示涨跌幅
        if (width > 35 && height > 40) {
          const change = d.data.change || 0;
          return `${change >= 0 ? '+' : ''}${change.toFixed(2)}%`;
        }
        return '';
      })
      .attr('font-size', d => {
        const width = d.x1 - d.x0;
        const height = d.y1 - d.y0;
        // 🔧 增大字体，最小9px
        if (width > 80 && height > 45) return '10px';
        if (width > 60 && height > 38) return '9px';
        if (width > 45 && height > 30) return '9px';
        return '9px';
      })
      .attr('fill', d => getTextColor(d.data.change));

    // Exit: 移除旧股票
    leaves.exit()
      .transition().duration(300)
      .style('opacity', 0)
      .remove();

    console.log(`✅ 热力图渲染完成: ${visibleSectors.length}个板块, ${root.leaves().length}只股票`);

    // 清理函数 - 🔧 只清理tooltip，不清理SVG（renderHeatmap开头已经处理清理逻辑）
    return () => {
      tooltip.remove();
      d3.selectAll('.enhanced-heatmap-tooltip').remove();
      d3.selectAll('.sector-detail-tooltip').remove();
      // 🔧 不要在这里清理SVG！renderHeatmap开头会自己清理（line 878: svg.selectAll('*').remove()）
      // 如果在这里清理，会导致从板块详情返回总览时出现黑屏
    };
  }, [allData, currentView, selectedSector]);

  // 🚀 新增：轻量级实时数据更新（仅更新颜色和文本，不重新计算布局）
  const updateRealtimeStocks = useCallback(() => {
    // 🔧 使用ref读取最新实时数据
    const currentRealtimeData = realtimeDataRef.current;
    if (!heatmapRef.current || Object.keys(currentRealtimeData).length === 0) return;

    const svg = d3.select(heatmapRef.current).select('svg');
    if (svg.empty()) return;

    console.log(`🔄 增量更新 ${Object.keys(currentRealtimeData).length} 只股票的实时数据`);

    // 🐛 调试：检查NVDA
    if (currentRealtimeData['NVDA']) {
      console.log('🐛 [updateRealtimeStocks] NVDA实时数据:', {
        price: currentRealtimeData['NVDA'].price,
        changePercent: currentRealtimeData['NVDA'].changePercent
      });
    }

    // 只更新有实时数据的股票
    Object.entries(currentRealtimeData).forEach(([symbol, data]) => {
      const leafGroup = svg.select(`.leaf[data-symbol="${symbol}"]`);
      if (leafGroup.empty()) {
        if (symbol === 'NVDA') {
          console.log('🐛 [updateRealtimeStocks] 找不到NVDA的DOM元素');
        }
        return;
      }

      const changePercent = data.changePercent;
      const price = data.price;

      // 🎨 添加闪烁效果（白色高亮 -> 正常颜色）
      const newColor = getStockColor(changePercent);
      const rect = leafGroup.select('.leaf-rect');
      
      // 先闪烁成白色，再过渡到目标颜色
      rect
        .attr('fill', 'rgba(255, 255, 255, 0.3)') // 白色闪烁
        .transition().duration(200)
        .attr('fill', newColor) // 过渡到目标颜色
        .on('end', function() {
          // 第二次闪烁，增强视觉效果
          d3.select(this)
            .transition().duration(200)
            .attr('fill', 'rgba(255, 255, 255, 0.15)')
            .transition().duration(300)
            .attr('fill', newColor);
        });

      // 更新价格文本
      leafGroup.select('.stock-price')
        .transition().duration(500)
        .text(() => {
          if (price >= 1000) return `$${(price/1000).toFixed(1)}k`;
          if (price >= 100) return `$${price.toFixed(1)}`;  // ✅ 100-999显示1位小数
          return `$${price.toFixed(2)}`;
        })
        .attr('fill', getTextColor(changePercent));

      // 更新涨跌幅文本
      leafGroup.select('.stock-change')
        .transition().duration(500)
        .text(`${changePercent >= 0 ? '+' : ''}${changePercent.toFixed(3)}%`)  // ✅ 统一3位小数
        .attr('fill', getTextColor(changePercent));
    });
  }, []); // 🔧 不依赖realtimeData状态，直接读取ref

  // 🔧 监听 realtimeData 变化，触发 D3.js DOM 更新
  useEffect(() => {
    if (!loading && Object.keys(realtimeData).length > 0) {
      console.log('🔄 实时数据更新，触发 D3.js DOM 更新');
      updateRealtimeStocks();
    }
  }, [realtimeData, loading, updateRealtimeStocks]);

  // 渲染单个板块详细视图
  const renderSectorDetail = (sectorCode) => {
    console.log('🔍 [renderSectorDetail] 开始渲染板块详细视图:', sectorCode);
    
    if (!allData[sectorCode]) {
      console.warn('⚠️  [renderSectorDetail] 板块数据不存在:', sectorCode);
      return;
    }

    const container = heatmapRef.current;
    if (!container) {
      console.error('⚠️  [renderSectorDetail] 容器不存在');
      return;
    }
    
    const width = container.clientWidth;
    const height = Math.max(container.clientHeight || 800, 600);

    // 彻底清除之前的内容，避免残影
    d3.select(container).selectAll('*').remove();
    // 确保移除所有可能的tooltip
    d3.selectAll('.enhanced-heatmap-tooltip').remove();
    d3.selectAll('.sector-detail-tooltip').remove();
    d3.selectAll('.heatmap-tooltip').remove();
    
    console.log('🧹 [renderSectorDetail] 已清除所有内容，准备渲染');

    const sectorData = allData[sectorCode];
    const stocks = sectorData.stocks;

    // 创建层次结构
    const root = d3.hierarchy({
      name: sectorData.name,
      children: stocks.map(stock => ({
        ...stock,
        sector: sectorData.name,
        marketCap: stock.marketCap && stock.marketCap > 0
          ? stock.marketCap // 优先使用API的真实市值
          : calculateMarketCap(stock) // 使用智能市值计算函数
      }))
    })
    .sum(d => d.marketCap || 1000000)
    .sort((a, b) => b.value - a.value);

    // 创建treemap布局
    const treemap = d3.treemap()
      .size([width, height])
      .padding(2)
      .round(true);

    treemap(root);

    // 创建SVG（使用相同的类名确保视图切换时能正确复用）
    const svg = d3.select(container)
      .append('svg')
      .attr('class', 'heatmap-svg') // ✅ 添加类名，与renderHeatmap保持一致
      .attr('width', width)
      .attr('height', height);

    // 创建提示框
    const tooltip = d3.select('body').append('div')
      .attr('class', 'sector-detail-tooltip')
      .style('position', 'absolute')
      .style('background', 'rgba(0, 0, 0, 0.9)')
      .style('color', 'white')
      .style('padding', '12px')
      .style('border-radius', '8px')
      .style('font-size', '12px')
      .style('pointer-events', 'none')
      .style('opacity', 0)
      .style('z-index', '10000');

    // 绘制股票矩形
    const leaf = svg.selectAll('.leaf')
      .data(root.leaves())
      .enter().append('g')
      .attr('class', 'leaf')
      .attr('data-symbol', d => d.data.symbol || d.data.name)
      .attr('transform', d => `translate(${d.x0},${d.y0})`);

    leaf.append('rect')
      .attr('class', 'leaf-rect') // ✅ 添加类名，使updateRealtimeStocks能找到并更新
      .attr('width', d => d.x1 - d.x0)
      .attr('height', d => d.y1 - d.y0)
      .attr('fill', d => {
        // 🔧 优先使用实时数据的涨跌幅计算颜色
        const symbol = d.data.symbol || d.data.name;
        const realtimeInfo = realtimeDataRef.current[symbol] || {};
        const changePercent = realtimeInfo.changePercent !== undefined ? 
                              realtimeInfo.changePercent : 
                              (d.data.changePercent || d.data.change || 0);
        return getStockColor(changePercent);
      })
      .attr('stroke', '#0F1217')
      .attr('stroke-width', 1)
      .style('cursor', 'pointer')
      .on('mouseover', function(event, d) {
        d3.select(this)
          .attr('stroke', '#4CAF50')
          .attr('stroke-width', 3);

        // 🔧 优先使用实时数据，回退到初始数据
        const symbol = d.data.symbol || d.data.name;
        const realtimeInfo = realtimeDataRef.current[symbol] || {};
        const displayPrice = realtimeInfo.price || d.data.price || 0;
        const displayChangePercent = realtimeInfo.changePercent !== undefined ? 
                                     realtimeInfo.changePercent : 
                                     (d.data.changePercent || d.data.change || 0);

        const changeColor = displayChangePercent > 0 ? '#4CAF50' : displayChangePercent < 0 ? '#F44336' : '#999';

        // 格式化市值显示
        const formatMarketCap = (value) => {
          if (!value) return 'N/A';
          if (value >= 1e12) return `$${(value / 1e12).toFixed(2)}T`;
          if (value >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
          if (value >= 1e6) return `$${(value / 1e6).toFixed(2)}M`;
          return `$${(value / 1e3).toFixed(2)}K`;
        };

        const tooltipPrice = (() => {
          if (displayPrice >= 100) return displayPrice.toFixed(1);
          return displayPrice.toFixed(2);
        })();
        
        tooltip
          .style('opacity', 1)
          .html(`
            <div style="font-weight: bold; margin-bottom: 8px; font-size: 14px;">${d.data.name}</div>
            <div>价格: $${tooltipPrice}</div>
            <div style="color: ${changeColor}; font-weight: bold; font-size: 13px;">
              涨跌: ${displayChangePercent >= 0 ? '+' : ''}${displayChangePercent.toFixed(2)}%
            </div>
            <div style="font-size: 11px; color: #ccc;">
              市值: ${formatMarketCap(d.value)}
            </div>
            <div style="font-size: 10px; color: #bbb; margin-top: 5px;">
              板块: ${sectorData.name}
            </div>
          `);
      })
      .on('mousemove', function(event) {
        tooltip
          .style('left', (event.pageX + 10) + 'px')
          .style('top', (event.pageY - 10) + 'px');
      })
      .on('mouseout', function() {
        d3.select(this)
          .attr('stroke', '#0F1217')
          .attr('stroke-width', 1);

        tooltip.style('opacity', 0);
      });

    // 添加股票名称 🔧 优化：降低显示门槛，优先显示股票代码
    leaf.append('text')
      .attr('x', d => (d.x1 - d.x0) / 2)
      .attr('y', d => (d.y1 - d.y0) / 2 - 5)
      .attr('text-anchor', 'middle')
      .attr('class', 'stock-name')
      .text(d => {
        const width = d.x1 - d.x0;
        const height = d.y1 - d.y0;
        const symbol = d.data.symbol || d.data.name;
        
        // 🔧 降低门槛，优先显示股票代码
        if (width > 60 && height > 30) {
          // 大方块：显示完整名称
          return d.data.name;
        } else if (width > 35 && height > 20) {
          // 中方块：截断名称或显示代码
          const maxChars = Math.floor(width / 8);
          if (maxChars >= 4) {
            return d.data.name.length > maxChars ?
              d.data.name.substring(0, maxChars - 2) + '..' :
              d.data.name;
          } else {
            // 太小就只显示股票代码
            return symbol.substring(0, Math.min(5, Math.floor(width / 6)));
          }
        }
        return '';
      })
      .attr('font-size', d => {
        const width = d.x1 - d.x0;
        const height = d.y1 - d.y0;
        // 🔧 增大字体，最小11px
        if (width > 100 && height > 50) return '14px';
        if (width > 70 && height > 35) return '12px';
        if (width > 45 && height > 22) return '11px';
        return '11px';
      })
      .attr('fill', d => {
        // 🔧 优先使用实时数据的涨跌幅计算文字颜色
        const symbol = d.data.symbol || d.data.name;
        const realtimeInfo = realtimeDataRef.current[symbol] || {};
        const changePercent = realtimeInfo.changePercent !== undefined ? 
                              realtimeInfo.changePercent : 
                              (d.data.changePercent || d.data.change || 0);
        return getTextColor(changePercent);
      })
      .attr('font-weight', 'bold')
      .style('pointer-events', 'none');

    // 添加价格 🔧 优化：降低显示门槛，增大字体
    leaf.append('text')
      .attr('x', d => (d.x1 - d.x0) / 2)
      .attr('y', d => (d.y1 - d.y0) / 2 + 10)
      .attr('text-anchor', 'middle')
      .attr('class', 'stock-price')
      .text(d => {
        const width = d.x1 - d.x0;
        const height = d.y1 - d.y0;
        // 🔧 降低门槛：宽度>40px 且高度>28px 就显示价格
        if (width > 40 && height > 28) {
          const symbol = d.data.symbol || d.data.name;
          const realtimeInfo = realtimeDataRef.current[symbol] || {};
          const price = realtimeInfo.price || d.data.price || 0;
          
          if (price >= 1000) return `$${(price/1000).toFixed(1)}k`;
          if (price >= 100) return `$${price.toFixed(1)}`;
          return `$${price.toFixed(2)}`;
        }
        return '';
      })
      .attr('font-size', d => {
        const width = d.x1 - d.x0;
        const height = d.y1 - d.y0;
        // 🔧 动态字体大小，最小10px
        if (width > 80 && height > 45) return '11px';
        return '10px';
      })
      .attr('fill', d => {
        // 🔧 优先使用实时数据的涨跌幅计算文字颜色
        const symbol = d.data.symbol || d.data.name;
        const realtimeInfo = realtimeDataRef.current[symbol] || {};
        const changePercent = realtimeInfo.changePercent !== undefined ? 
                              realtimeInfo.changePercent : 
                              (d.data.changePercent || d.data.change || 0);
        return getTextColor(changePercent);
      })
      .style('pointer-events', 'none');

    // 添加涨跌幅 🔧 优化：降低显示门槛
    leaf.append('text')
      .attr('x', d => (d.x1 - d.x0) / 2)
      .attr('y', d => (d.y1 - d.y0) / 2 + 25)
      .attr('text-anchor', 'middle')
      .attr('class', 'stock-change')
      .text(d => {
        const width = d.x1 - d.x0;
        const height = d.y1 - d.y0;
        // 🔧 降低门槛：宽度>40px 且高度>38px 就显示涨跌幅
        if (width > 40 && height > 38) {
          const symbol = d.data.symbol || d.data.name;
          const realtimeInfo = realtimeDataRef.current[symbol] || {};
          const changePercent = realtimeInfo.changePercent !== undefined ? 
                                realtimeInfo.changePercent : 
                                (d.data.changePercent || d.data.change || 0);
          return `${changePercent >= 0 ? '+' : ''}${changePercent.toFixed(2)}%`;
        }
        return '';
      })
      .attr('font-size', d => {
        const width = d.x1 - d.x0;
        const height = d.y1 - d.y0;
        // 🔧 动态字体大小，最小10px
        if (width > 80 && height > 45) return '11px';
        return '10px';
      })
      .attr('fill', d => {
        // 🔧 优先使用实时数据的涨跌幅计算文字颜色
        const symbol = d.data.symbol || d.data.name;
        const realtimeInfo = realtimeDataRef.current[symbol] || {};
        const changePercent = realtimeInfo.changePercent !== undefined ? 
                              realtimeInfo.changePercent : 
                              (d.data.changePercent || d.data.change || 0);
        return getTextColor(changePercent);
      })
      .attr('font-weight', 'bold')
      .style('pointer-events', 'none');

    // 返回清理函数
    return () => {
      tooltip.remove();
      d3.selectAll('.sector-detail-tooltip').remove();
    };
  };

  // 🔄 监听 API Config 页面的数据源设置变化（跨页面同步）
  useEffect(() => {
    const handleDataSourceChange = (event) => {
      const newSource = event.detail;
      console.log(`[跨页面同步] 数据源已切换为: ${newSource}`);
      setWsDataSource(newSource);
    };

    // 监听自定义事件
    window.addEventListener('wsDataSourceChanged', handleDataSourceChange);

    return () => {
      window.removeEventListener('wsDataSourceChanged', handleDataSourceChange);
    };
  }, []);

  // 初始化Socket.io连接用于进度监听
  useEffect(() => {
    const apiUrl = getApiBaseUrl();
    console.log('[Socket.io] 初始化连接到:', apiUrl);
    setWsStatus('connecting'); // 设置连接中状态
    const socketConnection = io(apiUrl);
    setSocket(socketConnection);
    socketRef.current = socketConnection;

    // 监听批处理进度事件
    socketConnection.on('batchProgress', (progress) => {
      console.log('收到批处理进度更新:', progress);
      setProgressInfo({
        currentBatch: progress.currentBatch || 0,
        totalBatches: progress.totalBatches || 0,
        percentage: progress.percentage || 0,
        processedStocks: progress.processedStocks || 0,
        totalStocks: progress.totalStocks || 0,
        currentStock: progress.currentStock || null
      });
    });

    // 监听实时股票数据更新
    socketConnection.on('stockUpdate', (data) => {
      // 🐛 调试：检查NVDA数据
      if (data.symbol === 'NVDA') {
        console.log(`🐛 [Socket.io] 接收NVDA数据:`, {
          symbol: data.symbol,
          price: data.price,
          changePercent: data.changePercent,
          timestamp: new Date(data.timestamp).toLocaleTimeString()
        });
      }
      
      // 🔧 详细调试：显示前5个收到的数据
      if (updateQueueRef.current.length < 5) {
        console.log(`🔍 WebSocket接收 #${updateQueueRef.current.length + 1}:`, {
          symbol: data.symbol,
          price: data.price,
          changePercent: data.changePercent,
          timestamp: new Date(data.timestamp).toLocaleTimeString()
        });
      }
      
      if (data && typeof data === 'object') {
        // 🔧 修复：使用updateQueueRef队列，让数据经过processUpdateQueue处理
        // 这样才会计算开盘价涨跌幅并更新D3.js颜色
        
        // 如果是单个股票数据
        if (data.symbol && data.price !== undefined) {
          const updateItem = {
            symbol: data.symbol,
            price: parseFloat(data.price),
            changePercent: data.changePercent !== undefined ? parseFloat(data.changePercent) : undefined,
            change: data.change !== undefined ? parseFloat(data.change) : undefined,
            volume: data.volume || 0,
            timestamp: data.timestamp || Date.now()
          };
          updateQueueRef.current.push(updateItem);
        }
        // 如果是批量数据
        else if (data.stocks && Array.isArray(data.stocks)) {
          let addedCount = 0;
          data.stocks.forEach(stock => {
            if (stock.symbol && stock.price !== undefined) {
              updateQueueRef.current.push({
                symbol: stock.symbol,
                price: parseFloat(stock.price),
                changePercent: stock.changePercent !== undefined ? parseFloat(stock.changePercent) : undefined,
                change: stock.change !== undefined ? parseFloat(stock.change) : undefined,
                volume: stock.volume || 0,
                timestamp: stock.timestamp || Date.now()
              });
              addedCount++;
            }
          });
          // 🔇 仅偶尔输出批量统计
          if (addedCount > 0 && Math.random() < 0.05) { // 5%概率输出
            console.log(`📦 批量入队: ${addedCount} 只股票`);
          }
        }

        // 更新最后更新时间
        setLastUpdateTime(new Date());
      }
    });

    // 监听连接状态
    socketConnection.on('connect', () => {
      console.log('✅ [Socket.io] 连接成功，准备接收实时数据');
      setWsStatus('connected'); // 设置已连接状态
      // 注意：订阅逻辑由专门的useEffect统一处理（避免闭包陷阱）
    });

    socketConnection.on('disconnect', () => {
      console.log('⚠️ [Socket.io] 连接断开');
      setWsStatus('disconnected'); // 设置断开连接状态
    });

    socketConnection.on('connect_error', (error) => {
      console.error('❌ [Socket.io] 连接错误:', error);
      setWsStatus('disconnected'); // 连接错误时设置为断开状态
    });

    return () => {
      if (socketConnection) {
        socketConnection.disconnect();
      }
    };
  }, []);

  // 订阅WebSocket实时数据（数据加载完成后 + 数据源切换时）
  useEffect(() => {
    const allDataCount = Object.keys(allData).length;
    
    // 🐛 调试：打印所有条件状态
    console.log(`🔍 [订阅检查] socket存在: ${!!socket}, 连接状态: ${socket?.connected}, wsStatus: ${wsStatus}, allData数量: ${allDataCount}`);

    // 🔧 简化条件：只要socket存在且allData有数据，就发送订阅（不检查connected状态）
    if (socket && allDataCount > 0) {
      console.log('🎯 [强制订阅] 条件满足，立即发送订阅请求');
      
      // 收集所有股票符号
      const allSymbols = [];
      Object.values(allData).forEach(sector => {
        if (sector && sector.stocks && Array.isArray(sector.stocks)) {
          sector.stocks.forEach(stock => {
            if (stock.symbol && !allSymbols.includes(stock.symbol)) {
              allSymbols.push(stock.symbol);
            }
          });
        }
      });

      console.log(`📡 [Socket.io] 订阅 ${allSymbols.length} 只股票，数据源: ${wsDataSource}`);
      console.log(`📋 订阅列表（前10只）:`, allSymbols.slice(0, 10), '...');
      
      // 🐛 调试：检查NVDA是否在订阅列表中
      if (allSymbols.includes('NVDA')) {
        console.log('✅ NVDA在订阅列表中');
      } else {
        console.error('❌ NVDA不在订阅列表中！');
      }
      
      // 🔧 转换数据源格式以匹配后端期待的格式
      const options = {
        tiingo: wsDataSource === 'both' || wsDataSource === 'tiingo',
        yahoo: wsDataSource === 'both' || wsDataSource === 'yahoo'
      };
      
      console.log(`📡 [Socket.io] 数据源配置:`, options);
      socket.emit('subscribe', { symbols: allSymbols, options });
    } else {
      console.log(`⏸️ [订阅跳过] socket: ${!!socket}, allData: ${allDataCount}`);
    }
  }, [socket, allData, wsDataSource, wsStatus]); // 🔧 添加wsStatus依赖

  // 初始化
  // 🔄 初始化时加载可用股票列表
  useEffect(() => {
    loadAvailableStocksFromServer();
  }, [loadAvailableStocksFromServer]);

  useEffect(() => {
    loadStockData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // 🔧 只在初次挂载时加载，避免循环触发

  // 监听板块数据变化
  useEffect(() => {
    const handleSectorDataChanged = () => {
      console.log('[EnhancedHeatmap] 板块数据已更新，重新加载...');
      loadAvailableStocksFromServer().then(() => {
        loadStockData();
      });
    };

    window.addEventListener('sectorDataChanged', handleSectorDataChanged);

    return () => {
      window.removeEventListener('sectorDataChanged', handleSectorDataChanged);
    };
  }, [loadStockData, loadAvailableStocksFromServer]);

  // 自动更新
  useEffect(() => {
    if (autoUpdate) {
      const intervalId = setInterval(() => {
        loadStockData();
      }, 180000); // 每3分钟更新一次

      return () => clearInterval(intervalId);
    }
  }, [autoUpdate, loadStockData]);

  // 🔧 重构：使用节流的增量更新（避免过于频繁）
  useEffect(() => {
    if (loading || Object.keys(allData).length === 0) return;
    
    // 使用节流：最多每500ms更新一次
    const throttleTimer = setTimeout(() => {
      if (Object.keys(realtimeDataRef.current).length > 0) {
        console.log(`🔄 实时数据更新，使用增量更新模式 (${Object.keys(realtimeDataRef.current).length}只股票)`);
        updateRealtimeStocks();
      }
    }, 500);
    
    return () => clearTimeout(throttleTimer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [realtimeData]); // 监听realtimeData变化，但通过节流控制更新频率

  // 🔧 渲染热力图：只在初始加载和视图切换时渲染，避免allData更新触发重绘
  // 使用useLayoutEffect确保在DOM更新后同步执行
  useLayoutEffect(() => {
    console.log('🔍 [useLayoutEffect] 触发检查:', {
      loading,
      hasData: Object.keys(allData).length > 0,
      currentView,
      prevView: prevViewRef.current,
      selectedSector,
      hasRendered: hasRenderedRef.current,
      containerExists: !!heatmapRef.current,
      containerSize: heatmapRef.current ? `${heatmapRef.current.clientWidth}x${heatmapRef.current.clientHeight}` : 'N/A'
    });
    
    if (!loading && Object.keys(allData).length > 0) {
      const isViewChanged = prevViewRef.current !== currentView;
      console.log('🔍 [useLayoutEffect] 视图是否变化:', isViewChanged, `(${prevViewRef.current} -> ${currentView})`);
      
      // 初始渲染或视图切换时才执行
      if (!hasRenderedRef.current || isViewChanged) {
        console.log('🎨 执行完整渲染:', hasRenderedRef.current ? `视图切换: ${prevViewRef.current} -> ${currentView}` : '初始加载');
        const cleanup = renderHeatmap();
        hasRenderedRef.current = true;
        prevViewRef.current = currentView; // 🔧 更新前一个视图状态
        return cleanup;
      } else {
        console.log('⏭️  [useLayoutEffect] 跳过渲染: 视图未变化');
      }
    } else {
      console.log('⏸️  [useLayoutEffect] 等待数据加载完成...');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, currentView, selectedSector, renderHeatmap]); // ✅ 添加renderHeatmap依赖

  // 窗口大小改变
  useEffect(() => {
    const handleResize = () => {
      if (!loading && Object.keys(allData).length > 0) {
        renderHeatmap();
      }
    };

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
    // 🔧 移除renderHeatmap依赖，避免循环渲染
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allData, loading, currentView, selectedSector]);

  // 🔧 只在初次加载且没有数据时显示全屏loading，否则静默更新
  const hasData = Object.keys(allData).length > 0;
  const showFullScreenLoading = loading && !hasData;
  
  if (showFullScreenLoading) {
    return (
      <div style={{ backgroundColor: '#0F1217', minHeight: '100vh', display: 'flex', justifyContent: 'center', alignItems: 'center' }}>
        <div style={{ textAlign: 'center', maxWidth: '600px', padding: '40px' }}>
          <div style={{
            width: '60px',
            height: '60px',
            border: '4px solid #2A2E3E',
            borderTop: '4px solid #4CAF50',
            borderRadius: '50%',
            margin: '0 auto 20px',
            animation: 'spin 1s linear infinite'
          }}></div>

          <p style={{ color: 'white', fontSize: '24px', margin: '10px 0' }}>
            {progressInfo.totalBatches > 0 ? '处理中...' : '加载中...'}
          </p>

          <p style={{ color: '#8B92A9', fontSize: '14px', marginBottom: '20px' }}>
            {progressInfo.totalBatches > 0 && progressInfo.currentBatch > 0 ?
              `第 ${progressInfo.currentBatch} 批 / 共 ${progressInfo.totalBatches} 批` :
              '正在获取所有板块数据'
            }
          </p>

          {/* 进度条 */}
          {progressInfo.totalBatches > 0 && (
            <div style={{ marginBottom: '20px' }}>
              <div style={{
                width: '100%',
                height: '8px',
                backgroundColor: '#2A2E3E',
                borderRadius: '4px',
                overflow: 'hidden',
                margin: '10px 0'
              }}>
                <div style={{
                  width: `${progressInfo.percentage}%`,
                  height: '100%',
                  backgroundColor: '#4CAF50',
                  borderRadius: '4px',
                  transition: 'width 0.3s ease-in-out'
                }}></div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', color: '#8B92A9', fontSize: '12px' }}>
                <span>进度: {progressInfo.percentage.toFixed(1)}%</span>
                <span>{progressInfo.processedStocks} / {progressInfo.totalStocks} 只股票</span>
              </div>

              {progressInfo.currentStock && (
                <p style={{ color: '#4CAF50', fontSize: '13px', margin: '10px 0 0 0' }}>
                  当前处理: {progressInfo.currentStock}
                </p>
              )}

              <div style={{ color: '#666', fontSize: '11px', marginTop: '15px', lineHeight: '1.4' }}>
                <div>• Yahoo API 限制：每分钟60个请求</div>
                <div>• 批处理优化：每批15只股票，间隔15秒</div>
                <div>• 预计完成时间：约8-10分钟</div>
              </div>
            </div>
          )}
        </div>
        <style>{`
          @keyframes spin {
            0% { transform: rotate(0deg); }
            100% { transform: rotate(360deg); }
          }
        `}</style>
      </div>
    );
  }

  // 综合错误状态：优先显示DataContext错误，其次显示本地错误
  const displayError = errors.api || error;

  if (displayError && Object.keys(allData).length === 0) {
    return (
      <div style={{ backgroundColor: '#0F1217', minHeight: '100vh', display: 'flex', justifyContent: 'center', alignItems: 'center' }}>
        <div style={{ textAlign: 'center' }}>
          <div style={{ color: '#F44336', fontSize: '24px', marginBottom: '20px' }}>加载失败</div>
          <p style={{ color: '#8B92A9', marginBottom: '30px' }}>{displayError}</p>
          <button
            onClick={refreshData}
            style={{
              padding: '12px 24px',
              backgroundColor: '#2A2E3E',
              color: 'white',
              border: 'none',
              borderRadius: '4px',
              cursor: 'pointer',
              fontSize: '14px'
            }}
            onMouseOver={(e) => e.target.style.backgroundColor = '#4CAF50'}
            onMouseOut={(e) => e.target.style.backgroundColor = '#2A2E3E'}
          >
            重试
          </button>
        </div>
      </div>
    );
  }

  const totalStocks = Object.values(allData).reduce((sum, sector) => sum + (sector.stocks?.length || 0), 0);
  const totalSectors = Object.keys(allData).length;

  // 🐛 调试：主组件渲染日志
  console.log('🎯 [EnhancedHeatmap] 主组件正在渲染，返回JSX');
  console.log('🎯 [EnhancedHeatmap] allData数量:', Object.keys(allData).length);
  console.log('🎯 [EnhancedHeatmap] socket状态:', socket?.connected);

  return (
    <div style={{ backgroundColor: '#0F1217', minHeight: '100vh', color: 'white' }}>
      {/* 顶部市场指标栏 */}
      <div style={{
        height: '60px',
        backgroundColor: '#1a1d29',
        borderBottom: '1px solid #2A2E3E',
        display: 'flex',
        alignItems: 'center',
        padding: '0 20px',
        gap: '40px'
      }}>
        <h1 style={{ fontSize: '20px', fontWeight: 'bold', margin: 0 }}>
          {currentView === 'sector-detail' && selectedSector
            ? `${allData[selectedSector]?.name} 板块详情`
            : '增强版热力图'
          }
        </h1>

        <div style={{ display: 'flex', gap: '20px', flex: 1, overflowX: 'auto' }}>
          {Object.keys(allData).map((sectorKey, index) => {
            const sector = allData[sectorKey];
            const avgChange = sector.stocks.reduce((sum, stock) => sum + (stock.change || 0), 0) / (sector.stocks.length || 1);
            const changeColor = avgChange >= 0 ? '#4CAF50' : '#F44336';
            return (
              <div key={index} style={{ display: 'flex', alignItems: 'center', gap: '8px', whiteSpace: 'nowrap' }}>
                <span style={{ color: '#8B92A9', fontSize: '12px' }}>{sector.name}</span>
                <span style={{ color: changeColor, fontSize: '12px' }}>
                  {avgChange >= 0 ? '+' : ''}{avgChange.toFixed(1)}%
                </span>
              </div>
            );
          })}
        </div>

        <div style={{ display: 'flex', gap: '10px', alignItems: 'center', fontSize: '12px', color: '#8B92A9' }}>
          <span>{totalStocks} 只股票 · {totalSectors} 个板块</span>
          {lastUpdateTime && (
            <span>更新: {lastUpdateTime.toLocaleTimeString('zh-CN', { hour12: false })}</span>
          )}
          {/* WebSocket连接状态 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <div
              style={{
                width: '8px',
                height: '8px',
                borderRadius: '50%',
                backgroundColor: wsStatus === 'connected' ? '#4CAF50' :
                                wsStatus === 'connecting' ? '#FF9800' : '#F44336'
              }}
            />
            <span style={{
              color: wsStatus === 'connected' ? '#4CAF50' :
                     wsStatus === 'connecting' ? '#FF9800' : '#F44336'
            }}>
              {wsStatus === 'connected' ? 'WS已连接' :
               wsStatus === 'connecting' ? 'WS连接中' : 'WS未连接'}
            </span>
          </div>

          {/* WebSocket数据源选择 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ color: '#8B92A9' }}>数据源:</span>
            <select
              value={wsDataSource}
              onChange={(e) => {
                const newSource = e.target.value;
                setWsDataSource(newSource);
                localStorage.setItem('wsDataSource', newSource); // 🔄 同步到 localStorage
                console.log(`[数据源切换] ${wsDataSource} → ${newSource}`);
                // 🔄 触发自定义事件，通知其他页面（如API配置页面）
                window.dispatchEvent(new CustomEvent('wsDataSourceChanged', { detail: newSource }));
              }}
              style={{
                padding: '2px 8px',
                fontSize: '12px',
                border: '1px solid #3A3F51',
                borderRadius: '4px',
                backgroundColor: '#1E2330',
                color: '#8B92A9',
                cursor: 'pointer',
                outline: 'none'
              }}
            >
              <option value="both">Tiingo + Yahoo</option>
              <option value="tiingo">Tiingo</option>
              <option value="yahoo">Yahoo Finance</option>
            </select>
          </div>

          {/* 缓存状态显示 */}
          {cacheInfo.used && cacheInfo.timestamp && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <div
                style={{
                  width: '8px',
                  height: '8px',
                  borderRadius: '50%',
                  backgroundColor: '#2196F3'
                }}
              />
              <span style={{ color: '#2196F3' }}>
                缓存 ({Math.floor((Date.now() - cacheInfo.timestamp) / 60000)}分钟前)
              </span>
            </div>
          )}

          {/* 缓存清除按钮 */}
          {cacheInfo.count > 0 && (
            <button
              onClick={clearCache}
              style={{
                padding: '4px 8px',
                backgroundColor: 'transparent',
                color: '#8B92A9',
                border: '1px solid #8B92A9',
                borderRadius: '3px',
                cursor: 'pointer',
                fontSize: '10px'
              }}
              onMouseOver={(e) => {
                e.target.style.backgroundColor = '#8B92A9';
                e.target.style.color = 'white';
              }}
              onMouseOut={(e) => {
                e.target.style.backgroundColor = 'transparent';
                e.target.style.color = '#8B92A9';
              }}
              title="清除缓存并重新加载数据"
            >
              清缓存
            </button>
          )}
        </div>

        <button
          onClick={() => window.location.href = '/'}
          style={{
            padding: '8px 16px',
            backgroundColor: '#2A2E3E',
            color: 'white',
            border: 'none',
            borderRadius: '4px',
            cursor: 'pointer'
          }}
        >
          返回首页
        </button>
      </div>

      {/* 主内容区 */}
      <div style={{ padding: '10px', minHeight: 'calc(100vh - 140px)' }}>
        <div 
          ref={heatmapRef} 
          style={{ 
            width: '100%', 
            height: 'calc(100vh - 140px)'
          }}
        ></div>
      </div>

      {/* 底部工具栏 */}
      <div style={{
        height: '60px',
        backgroundColor: '#1a1d29',
        borderTop: '1px solid #2A2E3E',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '0 20px',
        position: 'fixed',
        bottom: 0,
        left: 0,
        right: 0
      }}>
        <div style={{ display: 'flex', gap: '20px' }}>
          {/* 视图切换按钮 */}
          {currentView === 'sector-detail' ? (
            <button
              onClick={(e) => {
                e.stopPropagation(); // 🔧 阻止事件冒泡
                e.preventDefault(); // 🔧 阻止默认行为
                console.log('🔘 [按钮点击] 返回总览按钮被点击');
                console.log('🔘 当前状态:', { currentView, selectedSector, prevView: prevViewRef.current });
                
                // ✅ 只清除tooltip，不要删除SVG！让renderHeatmap负责清理和重建
                d3.selectAll('.enhanced-heatmap-tooltip').remove();
                d3.selectAll('.sector-detail-tooltip').remove();
                d3.selectAll('.heatmap-tooltip').remove();
                console.log('🧹 已清除tooltip');
                
                // 🔧 重置渲染标记和重试计数器，让useLayoutEffect重新渲染
                hasRenderedRef.current = false;
                renderRetryCountRef.current = 0; // 🔧 重置重试计数器
                console.log('🔧 已重置 hasRenderedRef.current = false, renderRetryCountRef.current = 0');
                
                // 更新状态（会触发useLayoutEffect自动调用renderHeatmap，renderHeatmap会负责清理和重建SVG）
                setSelectedSector(null);
                setCurrentView('combined');
                console.log('🔘 状态更新完成，等待useLayoutEffect触发渲染...');
              }}
              style={{
                padding: '8px 16px',
                backgroundColor: '#4CAF50',
                color: 'white',
                border: 'none',
                borderRadius: '4px',
                cursor: 'pointer',
                fontSize: '14px',
                fontWeight: 'bold'
              }}
            >
              ← 返回总览
            </button>
          ) : (
            <>
              <button
                onClick={(e) => {
                  e.stopPropagation(); // 🔧 阻止事件冒泡
                  console.log('🔘 [按钮点击] 全部板块按钮被点击');
                  console.log('🔘 当前状态:', { currentView, selectedSector });
                  setCurrentView('combined');
                  console.log('🔘 状态已更新: currentView -> combined');
                }}
                style={{
                  padding: '8px 16px',
                  backgroundColor: currentView === 'combined' ? '#4CAF50' : '#2A2E3E',
                  color: 'white',
                  border: 'none',
                  borderRadius: '4px',
                  cursor: 'pointer'
                }}
              >
                全部板块
              </button>
            </>
          )}

          <button
            onClick={refreshData}
            style={{
              padding: '8px 16px',
              backgroundColor: '#2A2E3E',
              color: 'white',
              border: 'none',
              borderRadius: '4px',
              cursor: 'pointer'
            }}
          >
            刷新数据
          </button>
        </div>

        {/* 颜色图例 - Digital Color Meter精确提取 */}
        <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
          <span style={{ fontSize: '12px', color: '#8B92A9' }}>涨跌分布:</span>
          <div style={{ display: 'flex', gap: '5px', alignItems: 'center' }}>
            {/* 负值：浅红→中红→深红 (跌多→跌少) */}
            <div style={{ width: '20px', height: '10px', backgroundColor: '#CE3F4D' }}></div>
            <span style={{ fontSize: '11px', color: '#8B92A9' }}>-3%</span>
            <div style={{ width: '20px', height: '10px', backgroundColor: '#8F2932' }}></div>
            <span style={{ fontSize: '11px', color: '#8B92A9' }}>-2%</span>
            <div style={{ width: '20px', height: '10px', backgroundColor: '#4D1C22' }}></div>
            <span style={{ fontSize: '11px', color: '#8B92A9' }}>-1%</span>
            {/* 零值：灰色 */}
            <div style={{ width: '20px', height: '10px', backgroundColor: '#8E98AB' }}></div>
            <span style={{ fontSize: '11px', color: '#8B92A9' }}>0%</span>
            {/* 正值：深绿→中绿→浅绿 (涨少→涨多) */}
            <div style={{ width: '20px', height: '10px', backgroundColor: '#223C31' }}></div>
            <span style={{ fontSize: '11px', color: '#8B92A9' }}>1%</span>
            <div style={{ width: '20px', height: '10px', backgroundColor: '#336B51' }}></div>
            <span style={{ fontSize: '11px', color: '#8B92A9' }}>2%</span>
            <div style={{ width: '20px', height: '10px', backgroundColor: '#4BA574' }}></div>
            <span style={{ fontSize: '11px', color: '#8B92A9' }}>3%</span>
          </div>
        </div>

        {/* 右侧控制 */}
        <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
            <input
              type="checkbox"
              checked={autoUpdate}
              onChange={(e) => setAutoUpdate(e.target.checked)}
            />
            <span style={{ fontSize: '12px' }}>自动刷新</span>
          </label>
        </div>
      </div>
    </div>
  );
};

export default EnhancedAllSectorsHeatmap;