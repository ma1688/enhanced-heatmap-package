import { getApiUrl } from '../config';

export class StockDataService {
  constructor() {
    // 后端API地址 - 动态检测本地或局域网访问
    this.apiUrl = process.env.REACT_APP_API_URL || getApiUrl();
    // 本地缓存（浏览器内存）
    this.localCache = new Map();
    this.cacheExpiry = 300000; // 缓存5分钟
    // 重试配置
    this.maxRetries = 3;
    this.retryDelay = 2000; // 初始重试延迟2秒
  }

  // 获取单个股票数据
  async getStockQuote(symbol) {
    try {
      const response = await fetch(`${this.apiUrl}/stock/${symbol}`);
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      const data = await response.json();
      return data;
    } catch (error) {
      console.error(`获取${symbol}数据失败:`, error);
      // 直接抛出错误，不返回默认值
      throw new Error(`获取${symbol}数据失败: ${error.message}`);
    }
  }

  // 批量获取股票数据（带缓存和重试）
  async getBatchQuotes(symbols) {
    const result = {};
    const symbolsNeedingFresh = [];
    const now = Date.now();

    // 第一步：检查本地缓存
    for (const symbol of symbols) {
      const cached = this.localCache.get(symbol);
      if (cached && (now - cached.timestamp < this.cacheExpiry)) {
        result[symbol] = cached.data;
      } else {
        symbolsNeedingFresh.push(symbol);
      }
    }

    console.log(`本地缓存命中: ${Object.keys(result).length}/${symbols.length}`);

    // 第二步：如果需要新数据，从API获取
    if (symbolsNeedingFresh.length > 0) {
      let retries = 0;
      let lastError = null;

      while (retries < this.maxRetries) {
        try {
          // 创建AbortController用于超时控制
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 15000); // 15秒超时

          const response = await fetch(`${this.apiUrl}/stocks/batch`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ symbols: symbolsNeedingFresh }),
            signal: controller.signal
          });

          clearTimeout(timeoutId);

          if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
          }

          const data = await response.json();

          // 将数组转换为以symbol为键的对象格式并缓存
          if (Array.isArray(data)) {
            data.forEach(stock => {
              const stockData = {
                ...stock,
                changePercent: stock.change,
                isCached: stock.isCached || false
              };
              result[stock.symbol] = stockData;

              // 更新本地缓存
              this.localCache.set(stock.symbol, {
                data: stockData,
                timestamp: now
              });
            });
          }

          console.log(`从API获取: ${data.length} 个股票数据`);
          break; // 成功则退出重试循环

        } catch (error) {
          lastError = error;
          retries++;

          if (retries < this.maxRetries) {
            const delay = this.retryDelay * Math.pow(2, retries - 1); // 指数退避
            console.warn(`API请求失败，${delay}ms后重试 (${retries}/${this.maxRetries}):`, error.message);
            await new Promise(resolve => setTimeout(resolve, delay));
          }
        }
      }

      // 第三步：如果API完全失败，使用过期缓存
      if (retries >= this.maxRetries) {
        console.error('API请求失败，尝试使用过期缓存:', lastError);

        for (const symbol of symbolsNeedingFresh) {
          const cached = this.localCache.get(symbol);
          if (cached) {
            // 使用过期缓存，但标记为陈旧数据
            result[symbol] = {
              ...cached.data,
              isStale: true,
              staleSince: new Date(cached.timestamp).toISOString()
            };
          } else {
            // 没有任何缓存，返回占位数据
            result[symbol] = {
              symbol: symbol,
              price: 0,
              change: 0,
              changePercent: 0,
              isPlaceholder: true
            };
          }
        }
      }
    }

    return result;
  }

  // 定时更新数据
  startAutoUpdate(symbols, callback, interval = 300000) {
    // 立即获取一次
    this.getBatchQuotes(symbols).then(callback);

    // 定时更新
    return setInterval(async () => {
      const data = await this.getBatchQuotes(symbols);
      callback(data);
    }, interval);
  }

  // 停止自动更新
  stopAutoUpdate(intervalId) {
    if (intervalId) {
      clearInterval(intervalId);
    }
  }

  // 获取股票搜索建议
  async searchStock(query) {
    try {
      const response = await fetch(`${this.apiUrl}/search/${encodeURIComponent(query)}`);
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      const data = await response.json();
      return data;
    } catch (error) {
      console.error('搜索股票失败:', error);
      return [];
    }
  }

  // 获取历史数据
  async getHistoricalData(symbol, period1, period2) {
    try {
      const response = await fetch(`${this.apiUrl}/stock/${symbol}/history`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ period1, period2 })
      });

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const data = await response.json();
      return data;
    } catch (error) {
      console.error(`获取${symbol}历史数据失败:`, error);
      return [];
    }
  }

  // 批量获取历史数据
  async getBatchHistoricalData(symbols, days = 90) {
    try {
      // 使用当前配置的API URL，但可能需要调整端口到5001
      const apiUrl = this.apiUrl.replace(':5001', ':5001');

      // 创建AbortController用于超时控制
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 30000); // 30秒超时（历史数据较大）

      const response = await fetch(`${apiUrl}/historical/batch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          symbols: symbols,
          days: days
        }),
        signal: controller.signal
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const data = await response.json();

      // 验证返回的数据格式
      if (data && typeof data === 'object') {
        console.log(`批量获取历史数据成功: ${Object.keys(data).length}/${symbols.length} 只股票`);
        return data;
      } else {
        console.warn('批量历史数据返回格式异常:', data);
        return {};
      }
    } catch (error) {
      console.error(`批量获取历史数据失败:`, error);
      throw new Error(`批量获取历史数据失败: ${error.message}`);
    }
  }

  // 按日期范围获取历史数据（用于动态加载）
  async getHistoricalDataByDateRange(symbol, startDate, endDate) {
    try {
      // 转换日期字符串为 ISO 格式
      const start = new Date(startDate).toISOString();
      const end = new Date(endDate).toISOString();

      const response = await fetch(`${this.apiUrl}/stock/${symbol}/history`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          period1: start,
          period2: end,
          interval: '1d' // 日K线
        })
      });

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const data = await response.json();

      // 转换为标准格式
      const formattedData = data.map(item => ({
        date: new Date(item.date).toISOString().split('T')[0], // YYYY-MM-DD格式
        open: item.open,
        high: item.high,
        low: item.low,
        close: item.close,
        volume: item.volume
      }));

      console.log(`[${symbol}] 动态加载 ${startDate} 到 ${endDate}: ${formattedData.length} 条数据`);
      return formattedData;
    } catch (error) {
      console.error(`获取${symbol}日期范围数据失败:`, error);
      return [];
    }
  }
}

// 创建单例实例
export const stockDataService = new StockDataService();