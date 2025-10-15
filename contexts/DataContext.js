import React, { createContext, useContext, useReducer, useEffect, useCallback } from 'react';
import * as d3 from 'd3';
import { stockDataService } from '../services/stockDataService';
import { smartCacheManager } from '../utils/cacheUtils';

/**
 * 统一数据上下文Provider
 * 整合CSV、API、WebSocket等多种数据源
 * 提供缓存、错误处理、自动重试等机制
 */

// 初始状态
const initialState = {
  // 数据存储
  csvData: {},           // CSV数据缓存 {sectorKey: stockArray}
  apiData: {},           // API数据缓存 {symbol: stockInfo}
  wsData: {},            // WebSocket实时数据
  historicalData: {},    // 历史数据缓存
  customSectors: {},     // 自定义板块数据 {sectorKey: stockArray}
  customSectorsInitialized: false, // 自定义板块初始化完成标志

  // 加载状态
  loading: {
    csv: false,
    api: false,
    ws: false,
    historical: false
  },

  // 错误状态
  errors: {
    csv: null,
    api: null,
    ws: null,
    historical: null
  },

  // 连接状态
  connections: {
    wsConnected: false,
    wsSubscriptions: new Set()
  },

  // 缓存控制
  cache: {
    csvTimestamp: null,
    apiTimestamp: null,
    ttl: 300000 // 5分钟TTL
  },

  // 配置
  config: {
    autoRefresh: true,
    refreshInterval: 300000, // 5分钟
    retryAttempts: 3,
    retryDelay: 1000
  }
};

// Action类型
const ActionTypes = {
  // CSV数据操作
  CSV_LOAD_START: 'CSV_LOAD_START',
  CSV_LOAD_SUCCESS: 'CSV_LOAD_SUCCESS',
  CSV_LOAD_ERROR: 'CSV_LOAD_ERROR',

  // API数据操作
  API_LOAD_START: 'API_LOAD_START',
  API_LOAD_SUCCESS: 'API_LOAD_SUCCESS',
  API_LOAD_ERROR: 'API_LOAD_ERROR',

  // WebSocket操作
  WS_CONNECT: 'WS_CONNECT',
  WS_DISCONNECT: 'WS_DISCONNECT',
  WS_DATA_UPDATE: 'WS_DATA_UPDATE',
  WS_SUBSCRIBE: 'WS_SUBSCRIBE',
  WS_UNSUBSCRIBE: 'WS_UNSUBSCRIBE',

  // 历史数据操作
  HISTORICAL_LOAD_START: 'HISTORICAL_LOAD_START',
  HISTORICAL_LOAD_SUCCESS: 'HISTORICAL_LOAD_SUCCESS',
  HISTORICAL_LOAD_ERROR: 'HISTORICAL_LOAD_ERROR',

  // 配置更新
  UPDATE_CONFIG: 'UPDATE_CONFIG',

  // 清理缓存
  CLEAR_CACHE: 'CLEAR_CACHE',

  // 自定义板块操作
  REGISTER_CUSTOM_SECTOR: 'REGISTER_CUSTOM_SECTOR',
  REMOVE_CUSTOM_SECTOR: 'REMOVE_CUSTOM_SECTOR',
  UPDATE_CUSTOM_SECTOR: 'UPDATE_CUSTOM_SECTOR',
  SET_CUSTOM_SECTORS_INITIALIZED: 'SET_CUSTOM_SECTORS_INITIALIZED'
};

// Reducer函数
const dataReducer = (state, action) => {
  switch (action.type) {
    case ActionTypes.CSV_LOAD_START:
      return {
        ...state,
        loading: { ...state.loading, csv: true },
        errors: { ...state.errors, csv: null }
      };

    case ActionTypes.CSV_LOAD_SUCCESS:
      return {
        ...state,
        loading: { ...state.loading, csv: false },
        csvData: { ...state.csvData, ...action.payload },
        cache: { ...state.cache, csvTimestamp: Date.now() }
      };

    case ActionTypes.CSV_LOAD_ERROR:
      return {
        ...state,
        loading: { ...state.loading, csv: false },
        errors: { ...state.errors, csv: action.payload }
      };

    case ActionTypes.API_LOAD_START:
      return {
        ...state,
        loading: { ...state.loading, api: true },
        errors: { ...state.errors, api: null }
      };

    case ActionTypes.API_LOAD_SUCCESS:
      return {
        ...state,
        loading: { ...state.loading, api: false },
        apiData: { ...state.apiData, ...action.payload },
        cache: { ...state.cache, apiTimestamp: Date.now() }
      };

    case ActionTypes.API_LOAD_ERROR:
      return {
        ...state,
        loading: { ...state.loading, api: false },
        errors: { ...state.errors, api: action.payload }
      };

    case ActionTypes.WS_CONNECT:
      return {
        ...state,
        connections: { ...state.connections, wsConnected: true }
      };

    case ActionTypes.WS_DISCONNECT:
      return {
        ...state,
        connections: {
          ...state.connections,
          wsConnected: false,
          wsSubscriptions: new Set()
        },
        wsData: {} // 清空WebSocket数据
      };

    case ActionTypes.WS_DATA_UPDATE:
      return {
        ...state,
        wsData: { ...state.wsData, ...action.payload }
      };

    case ActionTypes.WS_SUBSCRIBE:
      return {
        ...state,
        connections: {
          ...state.connections,
          wsSubscriptions: new Set([...state.connections.wsSubscriptions, action.payload])
        }
      };

    case ActionTypes.WS_UNSUBSCRIBE:
      const newSubscriptions = new Set(state.connections.wsSubscriptions);
      newSubscriptions.delete(action.payload);
      return {
        ...state,
        connections: {
          ...state.connections,
          wsSubscriptions: newSubscriptions
        }
      };

    case ActionTypes.HISTORICAL_LOAD_START:
      return {
        ...state,
        loading: { ...state.loading, historical: true },
        errors: { ...state.errors, historical: null }
      };

    case ActionTypes.HISTORICAL_LOAD_SUCCESS:
      return {
        ...state,
        loading: { ...state.loading, historical: false },
        historicalData: { ...state.historicalData, ...action.payload }
      };

    case ActionTypes.HISTORICAL_LOAD_ERROR:
      return {
        ...state,
        loading: { ...state.loading, historical: false },
        errors: { ...state.errors, historical: action.payload }
      };

    case ActionTypes.UPDATE_CONFIG:
      return {
        ...state,
        config: { ...state.config, ...action.payload }
      };

    case ActionTypes.CLEAR_CACHE:
      return {
        ...state,
        csvData: {},
        apiData: {},
        historicalData: {},
        cache: {
          ...state.cache,
          csvTimestamp: null,
          apiTimestamp: null
        }
      };

    case ActionTypes.REGISTER_CUSTOM_SECTOR:
      console.log(`Reducer: REGISTER_CUSTOM_SECTOR - key: "${action.payload.key}"，数据:`, action.payload.data);
      const newState = {
        ...state,
        customSectors: {
          ...state.customSectors,
          [action.payload.key]: action.payload.data
        }
      };
      console.log('Reducer: 更新后的 customSectors:', newState.customSectors);
      return newState;

    case ActionTypes.REMOVE_CUSTOM_SECTOR:
      const { [action.payload]: removed, ...remainingCustomSectors } = state.customSectors;
      return {
        ...state,
        customSectors: remainingCustomSectors
      };

    case ActionTypes.UPDATE_CUSTOM_SECTOR:
      return {
        ...state,
        customSectors: {
          ...state.customSectors,
          [action.payload.key]: action.payload.data
        }
      };

    case ActionTypes.SET_CUSTOM_SECTORS_INITIALIZED:
      return {
        ...state,
        customSectorsInitialized: action.payload
      };

    default:
      return state;
  }
};

// 创建Context
const DataContext = createContext();

// DataContextProvider组件
export const DataContextProvider = ({ children }) => {
  const [state, dispatch] = useReducer(dataReducer, initialState);

  // 初始化智能缓存管理器
  useEffect(() => {
    smartCacheManager.setApiService(stockDataService);
  }, []);

  // Nifty板块配置
  const niftySectors = [
    { key: 'NIFTYMETAL', name: 'Nifty Metal', file: 'NIFTYMETAL_stock_data.csv' },
    { key: 'BANKNIFTY', name: 'Nifty Bank', file: 'BANKNIFTY_stock_data.csv' },
    { key: 'NIFTYIT', name: 'Nifty IT', file: 'NIFTYIT_stock_data.csv' },
    { key: 'NIFTYAUTO', name: 'Nifty Auto', file: 'NIFTYAUTO_stock_data.csv' },
    { key: 'NIFTYENERGY', name: 'Nifty Energy', file: 'NIFTYENERGY_stock_data.csv' },
    { key: 'NIFTYPHARMA', name: 'Nifty Pharma', file: 'NIFTYPHARMA_stock_data.csv' },
    { key: 'NIFTYFMCG', name: 'Nifty FMCG', file: 'NIFTYFMCG_stock_data.csv' },
    { key: 'NIFTYCONSUMP', name: 'Nifty Consumer', file: 'NIFTYCONSUMP_stock_data.csv' },
    { key: 'NIFTYFINANCE', name: 'Nifty Finance', file: 'NIFTYFINANCE_stock_data.csv' }
  ];

  // CSV数据加载函数 - 使用智能缓存管理器
  const loadCSVData = useCallback(async (sectors = niftySectors, basePath = '/Scraped_data/') => {
    dispatch({ type: ActionTypes.CSV_LOAD_START });

    try {
      const csvData = await smartCacheManager.loadData({
        type: 'csv',
        sectors: sectors.map(sector => ({
          ...sector,
          file: `${basePath}${sector.file}`
        }))
      });

      // 验证数据有效性
      const totalStocks = Object.values(csvData).reduce((sum, stocks) => sum + stocks.length, 0);
      if (totalStocks === 0) {
        throw new Error('没有加载到有效的股票数据');
      }

      dispatch({ type: ActionTypes.CSV_LOAD_SUCCESS, payload: csvData });
      return csvData;

    } catch (error) {
      console.error('CSV加载失败:', error);
      dispatch({ type: ActionTypes.CSV_LOAD_ERROR, payload: error.message });
      throw error;
    }
  }, []);

  // API数据加载函数 - 使用智能缓存管理器
  const loadAPIData = useCallback(async (symbols) => {
    dispatch({ type: ActionTypes.API_LOAD_START });

    try {
      const apiData = await smartCacheManager.loadData({
        type: 'api',
        symbols
      });

      dispatch({ type: ActionTypes.API_LOAD_SUCCESS, payload: apiData });
      return apiData;
    } catch (error) {
      console.error('API加载失败:', error);
      dispatch({ type: ActionTypes.API_LOAD_ERROR, payload: error.message });
      throw error;
    }
  }, []);

  // 历史数据加载函数
  const loadHistoricalData = useCallback(async (filePath) => {
    dispatch({ type: ActionTypes.HISTORICAL_LOAD_START });

    try {
      const data = await d3.csv(filePath);
      const processedData = { [filePath]: data };

      dispatch({ type: ActionTypes.HISTORICAL_LOAD_SUCCESS, payload: processedData });
      return data;
    } catch (error) {
      console.error('历史数据加载失败:', error);
      dispatch({ type: ActionTypes.HISTORICAL_LOAD_ERROR, payload: error.message });
      throw error;
    }
  }, []);

  // WebSocket连接管理
  const connectWebSocket = useCallback(() => {
    dispatch({ type: ActionTypes.WS_CONNECT });
    // WebSocket实现细节可以在这里添加
  }, []);

  const disconnectWebSocket = useCallback(() => {
    dispatch({ type: ActionTypes.WS_DISCONNECT });
  }, []);

  // 订阅/取消订阅WebSocket数据
  const subscribe = useCallback((symbol) => {
    dispatch({ type: ActionTypes.WS_SUBSCRIBE, payload: symbol });
  }, []);

  const unsubscribe = useCallback((symbol) => {
    dispatch({ type: ActionTypes.WS_UNSUBSCRIBE, payload: symbol });
  }, []);

  // 混合数据加载 - 优先API，降级CSV
  const loadMixedData = useCallback(async (symbols, sectors = niftySectors) => {
    try {
      // 优先尝试API数据
      return await smartCacheManager.loadData({
        type: 'mixed',
        symbols,
        sectors,
        preferCache: true
      });
    } catch (error) {
      console.warn('Mixed loading failed, using CSV only:', error);
      return await loadCSVData(sectors);
    }
  }, [loadCSVData]);

  // 更新配置
  const updateConfig = useCallback((newConfig) => {
    dispatch({ type: ActionTypes.UPDATE_CONFIG, payload: newConfig });
  }, []);

  // 清理缓存
  const clearCache = useCallback(() => {
    smartCacheManager.clearAll();
    dispatch({ type: ActionTypes.CLEAR_CACHE });
  }, []);

  // 获取缓存状态
  const getCacheStatus = useCallback(() => {
    return smartCacheManager.getCacheStatus();
  }, []);

  // 数据是否需要刷新的检查函数
  const needsRefresh = useCallback((dataType) => {
    const timestamp = state.cache[`${dataType}Timestamp`];
    if (!timestamp) return true;

    const now = Date.now();
    return (now - timestamp) > state.cache.ttl;
  }, [state.cache]);

  // 创建层次化数据结构（用于D3渲染）
  const createHierarchicalData = useCallback((dataSource = 'csv') => {
    const sourceData = dataSource === 'csv' ? state.csvData : state.apiData;

    // 合并常规数据和自定义板块数据
    const allData = { ...sourceData };

    // 添加自定义板块数据
    Object.entries(state.customSectors).forEach(([sectorName, stocks]) => {
      if (stocks && stocks.length > 0) {
        // 使用自定义板块名称作为key，添加 'custom_' 前缀避免冲突
        const customKey = `custom_${sectorName}`;
        allData[customKey] = stocks.map(stock => ({
          ...stock,
          sector: sectorName,
          isCustomSector: true
        }));
      }
    });

    return {
      name: "root",
      children: Object.entries(allData).map(([sectorKey, stocks]) => {
        if (stocks.length === 0) return null;

        return {
          name: stocks[0].sector || sectorKey,
          sectorKey: sectorKey,
          isCustomSector: stocks[0].isCustomSector || false,
          children: stocks.map(stock => ({
            ...stock,
            sectorKey: sectorKey,
            size: Math.min(Math.max(Math.abs(stock.change), 0.5), 10) + 1
          }))
        };
      }).filter(Boolean)
    };
  }, [state.csvData, state.apiData, state.customSectors]);

  // 获取数据统计信息
  const getDataStats = useCallback((dataSource = 'csv') => {
    const sourceData = dataSource === 'csv' ? state.csvData : state.apiData;

    const stats = {
      totalSectors: 0,
      totalStocks: 0,
      gainers: 0,
      losers: 0,
      unchanged: 0,
      maxGain: 0,
      maxLoss: 0,
      sectorStats: {}
    };

    Object.entries(sourceData).forEach(([sectorKey, stocks]) => {
      if (stocks.length > 0) {
        stats.totalSectors++;
        stats.totalStocks += stocks.length;

        const sectorStat = {
          name: stocks[0].sector || sectorKey,
          count: stocks.length,
          gainers: 0,
          losers: 0,
          unchanged: 0
        };

        stocks.forEach(stock => {
          if (stock.change > 0) {
            stats.gainers++;
            sectorStat.gainers++;
            stats.maxGain = Math.max(stats.maxGain, stock.change);
          } else if (stock.change < 0) {
            stats.losers++;
            sectorStat.losers++;
            stats.maxLoss = Math.min(stats.maxLoss, stock.change);
          } else {
            stats.unchanged++;
            sectorStat.unchanged++;
          }
        });

        stats.sectorStats[sectorKey] = sectorStat;
      }
    });

    return stats;
  }, [state.csvData, state.apiData]);

  // 自定义板块管理函数
  const registerCustomSector = useCallback((fileName, stockData) => {
    try {
      // 从文件名生成板块键值和名称
      const sectorName = fileName.replace(/\.csv$/i, '');
      const sectorKey = `custom_${sectorName}`;

      // 验证股票数据格式
      if (!Array.isArray(stockData) || stockData.length === 0) {
        throw new Error('股票数据格式无效或为空');
      }

      // 标准化股票数据格式
      const normalizedData = stockData.map(stock => ({
        name: stock.name || stock.symbol,
        symbol: stock.symbol,
        sector: sectorName,
        change: stock.change || 0,
        price: stock.price || 0,
        isCustom: true
      }));

      // 分发注册action
      dispatch({
        type: ActionTypes.REGISTER_CUSTOM_SECTOR,
        payload: {
          key: sectorKey,
          data: normalizedData
        }
      });

      // 同时保存到localStorage以便持久化
      localStorage.setItem(`custom_sector_${sectorKey}`, JSON.stringify(normalizedData));
      localStorage.setItem(`custom_sector_${sectorKey}_timestamp`, new Date().toISOString());

      return {
        key: sectorKey,
        name: sectorName,
        count: normalizedData.length,
        success: true
      };
    } catch (error) {
      console.error('注册自定义板块失败:', error);
      throw error;
    }
  }, []);

  const getCustomSectors = useCallback(() => {
    return Object.keys(state.customSectors).map(key => {
      const data = state.customSectors[key];
      return {
        key,
        name: data[0]?.sector || key.replace('custom_', ''),
        count: data.length,
        lastUpdated: localStorage.getItem(`custom_sector_${key}_timestamp`)
      };
    });
  }, [state.customSectors]);

  // 根据板块名称获取自定义板块的股票数据
  const getCustomSectorData = useCallback((sectorName) => {
    console.log(`getCustomSectorData 查找板块: "${sectorName}"`);

    // 优先从localStorage直接读取以避免状态同步问题
    try {
      const keys = Object.keys(localStorage).filter(key => key.startsWith('custom_sector_') && !key.endsWith('_timestamp'));
      console.log('localStorage中找到的keys:', keys);

      for (const key of keys) {
        const data = JSON.parse(localStorage.getItem(key));
        console.log(`检查localStorage key: "${key}"，数据:`, data);

        if (data && data.length > 0) {
          console.log(`第一个股票的sector: "${data[0].sector}"`);
          if (data[0].sector === sectorName) {
            console.log(`匹配成功！返回数据:`, data);
            return data;
          }
        }
      }
    } catch (error) {
      console.error('从localStorage读取自定义板块数据失败:', error);
    }

    // 备用：从React状态读取
    console.log('从React状态查找，当前 customSectors:', state.customSectors);
    for (const [key, stockData] of Object.entries(state.customSectors)) {
      console.log(`检查状态 key: "${key}"，stockData:`, stockData);
      if (stockData && stockData.length > 0) {
        console.log(`第一个股票的sector: "${stockData[0].sector}"`);
        if (stockData[0].sector === sectorName) {
          console.log(`状态匹配成功！返回数据:`, stockData);
          return stockData;
        }
      }
    }

    console.log(`未找到匹配的板块数据`);
    return null;
  }, [state.customSectors]);

  const removeCustomSector = useCallback((sectorKey) => {
    dispatch({
      type: ActionTypes.REMOVE_CUSTOM_SECTOR,
      payload: sectorKey
    });

    // 同时从localStorage中移除
    localStorage.removeItem(`custom_sector_${sectorKey}`);
    localStorage.removeItem(`custom_sector_${sectorKey}_timestamp`);
  }, []);

  const updateCustomSector = useCallback((sectorKey, stockData) => {
    const normalizedData = stockData.map(stock => ({
      ...stock,
      isCustom: true
    }));

    dispatch({
      type: ActionTypes.UPDATE_CUSTOM_SECTOR,
      payload: {
        key: sectorKey,
        data: normalizedData
      }
    });

    // 更新localStorage
    localStorage.setItem(`custom_sector_${sectorKey}`, JSON.stringify(normalizedData));
    localStorage.setItem(`custom_sector_${sectorKey}_timestamp`, new Date().toISOString());
  }, []);

  // 在组件初始化时从localStorage恢复自定义板块
  useEffect(() => {
    const restoreCustomSectors = () => {
      console.log('开始恢复自定义板块...');
      const keys = Object.keys(localStorage).filter(key => key.startsWith('custom_sector_') && !key.endsWith('_timestamp'));
      console.log('找到的localStorage keys:', keys);

      keys.forEach(key => {
        try {
          const data = JSON.parse(localStorage.getItem(key));
          const sectorKey = key.replace('custom_sector_', '');
          console.log(`恢复板块: ${sectorKey}，数据:`, data);

          dispatch({
            type: ActionTypes.REGISTER_CUSTOM_SECTOR,
            payload: {
              key: sectorKey,
              data
            }
          });
          console.log(`成功分发 REGISTER_CUSTOM_SECTOR for ${sectorKey}`);
        } catch (error) {
          console.error(`恢复自定义板块失败: ${key}`, error);
        }
      });

      // 恢复完成后设置初始化标志
      dispatch({
        type: ActionTypes.SET_CUSTOM_SECTORS_INITIALIZED,
        payload: true
      });
      console.log('自定义板块初始化完成');
    };

    restoreCustomSectors();
  }, []);

  // 自动刷新机制
  useEffect(() => {
    if (state.config.autoRefresh) {
      const interval = setInterval(() => {
        // 检查CSV数据是否需要刷新
        if (needsRefresh('csv') && Object.keys(state.csvData).length > 0) {
          loadCSVData();
        }

        // 检查API数据是否需要刷新
        if (needsRefresh('api') && Object.keys(state.apiData).length > 0) {
          const symbols = Object.keys(state.apiData);
          loadAPIData(symbols);
        }
      }, state.config.refreshInterval);

      return () => clearInterval(interval);
    }
  }, [state.config.autoRefresh, state.config.refreshInterval, needsRefresh, loadCSVData, loadAPIData, state.csvData, state.apiData]);

  // Context值
  const contextValue = {
    // 状态
    ...state,

    // 数据加载函数
    loadCSVData,
    loadAPIData,
    loadHistoricalData,
    loadMixedData,

    // WebSocket管理
    connectWebSocket,
    disconnectWebSocket,
    subscribe,
    unsubscribe,

    // 工具函数
    createHierarchicalData,
    getDataStats,
    needsRefresh,
    updateConfig,
    clearCache,
    getCacheStatus,

    // 自定义板块管理
    registerCustomSector,
    getCustomSectors,
    getCustomSectorData,
    removeCustomSector,
    updateCustomSector,

    // 配置常量
    niftySectors
  };

  return (
    <DataContext.Provider value={contextValue}>
      {children}
    </DataContext.Provider>
  );
};

// 自定义Hook
export const useDataContext = () => {
  const context = useContext(DataContext);
  if (!context) {
    throw new Error('useDataContext must be used within a DataContextProvider');
  }
  return context;
};

export default DataContext;