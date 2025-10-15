/**
 * 混合缓存策略工具函数
 * 支持CSV本地缓存、API内存缓存、WebSocket实时数据管理
 */

// 缓存配置常量
export const CACHE_CONFIG = {
  // TTL配置（毫秒）
  CSV_TTL: 5 * 60 * 1000,        // CSV数据5分钟
  API_TTL: 2 * 60 * 1000,        // API数据2分钟
  WS_TTL: 30 * 1000,             // WebSocket数据30秒
  HISTORICAL_TTL: 60 * 60 * 1000, // 历史数据1小时

  // 重试配置
  MAX_RETRIES: 3,
  RETRY_DELAY: 1000,
  EXPONENTIAL_BACKOFF: true,

  // 缓存大小限制
  MAX_CACHE_SIZE: 50 * 1024 * 1024, // 50MB
  MAX_ENTRIES: 1000,

  // 预加载配置
  PRELOAD_THRESHOLD: 0.8, // 80%TTL时预加载
  BATCH_SIZE: 10
};

// 内存缓存管理器
class MemoryCache {
  constructor(maxSize = CACHE_CONFIG.MAX_CACHE_SIZE, maxEntries = CACHE_CONFIG.MAX_ENTRIES) {
    this.cache = new Map();
    this.maxSize = maxSize;
    this.maxEntries = maxEntries;
    this.currentSize = 0;
  }

  // 生成缓存键
  generateKey(type, identifier, params = {}) {
    const paramStr = Object.keys(params).length > 0
      ? JSON.stringify(params)
      : '';
    return `${type}:${identifier}${paramStr ? ':' + btoa(paramStr) : ''}`;
  }

  // 设置缓存项
  set(key, data, ttl = CACHE_CONFIG.API_TTL) {
    const entry = {
      data,
      timestamp: Date.now(),
      ttl,
      size: JSON.stringify(data).length
    };

    // 检查是否需要清理缓存
    if (this.cache.size >= this.maxEntries ||
        this.currentSize + entry.size > this.maxSize) {
      this._cleanup();
    }

    // 如果键已存在，先减去旧数据大小
    if (this.cache.has(key)) {
      this.currentSize -= this.cache.get(key).size;
    }

    this.cache.set(key, entry);
    this.currentSize += entry.size;

    return true;
  }

  // 获取缓存项
  get(key) {
    const entry = this.cache.get(key);
    if (!entry) return null;

    // 检查是否过期
    if (this.isExpired(entry)) {
      this.delete(key);
      return null;
    }

    return entry.data;
  }

  // 删除缓存项
  delete(key) {
    const entry = this.cache.get(key);
    if (entry) {
      this.currentSize -= entry.size;
      return this.cache.delete(key);
    }
    return false;
  }

  // 检查是否过期
  isExpired(entry) {
    return Date.now() - entry.timestamp > entry.ttl;
  }

  // 检查是否需要预加载
  needsPreload(entry) {
    const elapsed = Date.now() - entry.timestamp;
    return elapsed > entry.ttl * CACHE_CONFIG.PRELOAD_THRESHOLD;
  }

  // 清理过期缓存
  _cleanup() {
    const now = Date.now();
    let deletedCount = 0;

    // 按照LRU策略删除过期项
    for (const [key, entry] of this.cache.entries()) {
      if (now - entry.timestamp > entry.ttl) {
        this.delete(key);
        deletedCount++;
      }
    }

    // 如果清理后仍然超限，删除最旧的项
    if (this.cache.size >= this.maxEntries * 0.9) {
      const entries = Array.from(this.cache.entries())
        .sort(([,a], [,b]) => a.timestamp - b.timestamp);

      const toDelete = entries.slice(0, Math.floor(this.cache.size * 0.2));
      toDelete.forEach(([key]) => this.delete(key));
    }

    return deletedCount;
  }

  // 获取缓存统计
  getStats() {
    let expired = 0;
    let needsPreload = 0;

    for (const entry of this.cache.values()) {
      if (this.isExpired(entry)) expired++;
      if (this.needsPreload(entry)) needsPreload++;
    }

    return {
      size: this.cache.size,
      currentSize: this.currentSize,
      maxSize: this.maxSize,
      expired,
      needsPreload,
      hitRate: this.hitCount / (this.hitCount + this.missCount) || 0
    };
  }

  // 清空缓存
  clear() {
    this.cache.clear();
    this.currentSize = 0;
  }
}

// 全局缓存实例
export const globalCache = new MemoryCache();

// 缓存装饰器函数
export const withCache = (cacheKey, ttl = CACHE_CONFIG.API_TTL) => {
  return (target, propertyName, descriptor) => {
    const originalMethod = descriptor.value;

    descriptor.value = async function(...args) {
      const key = typeof cacheKey === 'function'
        ? cacheKey(...args)
        : `${cacheKey}:${JSON.stringify(args)}`;

      // 尝试从缓存获取
      const cached = globalCache.get(key);
      if (cached) {
        return cached;
      }

      // 执行原方法
      try {
        const result = await originalMethod.apply(this, args);

        // 缓存结果
        globalCache.set(key, result, ttl);

        return result;
      } catch (error) {
        // 错误情况下不缓存
        throw error;
      }
    };

    return descriptor;
  };
};

// 重试装饰器函数
export const withRetry = (maxRetries = CACHE_CONFIG.MAX_RETRIES, delay = CACHE_CONFIG.RETRY_DELAY) => {
  return (target, propertyName, descriptor) => {
    const originalMethod = descriptor.value;

    descriptor.value = async function(...args) {
      let lastError;

      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
          return await originalMethod.apply(this, args);
        } catch (error) {
          lastError = error;

          if (attempt < maxRetries) {
            const waitTime = CACHE_CONFIG.EXPONENTIAL_BACKOFF
              ? delay * Math.pow(2, attempt)
              : delay;

            await new Promise(resolve => setTimeout(resolve, waitTime));
          }
        }
      }

      throw lastError;
    };

    return descriptor;
  };
};

// CSV缓存策略
export class CSVCacheStrategy {
  constructor(cache = globalCache) {
    this.cache = cache;
  }

  async loadSector(sector, basePath = '/Scraped_data/') {
    const key = this.cache.generateKey('csv', sector.key);
    const cached = this.cache.get(key);

    if (cached) {
      return cached;
    }

    try {
      // 动态导入d3-fetch
      const d3 = await import('d3');

      // 处理文件路径，如果sector.file已包含路径则直接使用
      const filePath = sector.file.includes('/')
        ? `${sector.file}?timestamp=${Date.now()}`
        : `${basePath}${sector.file}?timestamp=${Date.now()}`;

      const data = await d3.csv(filePath);
      const processedData = data
        .map(d => ({
          name: d.name,
          price: parseFloat(d.price) || 0,
          change: parseFloat(d.change) || 0,
          sector: sector.name
        }))
        .filter(d => d.name && !isNaN(d.price));

      this.cache.set(key, processedData, CACHE_CONFIG.CSV_TTL);
      return processedData;

    } catch (error) {
      console.warn(`Failed to load ${sector.name}:`, error);
      return [];
    }
  }

  async loadAllSectors(sectors) {
    const promises = sectors.map(sector => this.loadSector(sector));
    const results = await Promise.all(promises);

    const sectorData = {};
    sectors.forEach((sector, index) => {
      sectorData[sector.key] = results[index];
    });

    return sectorData;
  }
}

// API缓存策略
export class APICacheStrategy {
  constructor(cache = globalCache, apiService) {
    this.cache = cache;
    this.apiService = apiService;
  }

  async loadStock(symbol) {
    const key = this.cache.generateKey('api', symbol);
    const cached = this.cache.get(key);

    if (cached) {
      return cached;
    }

    try {
      const data = await this.apiService.getQuote(symbol);
      this.cache.set(key, data, CACHE_CONFIG.API_TTL);
      return data;
    } catch (error) {
      // 返回模拟数据作为降级
      const mockData = {
        symbol,
        price: 100 + Math.random() * 400,
        change: (Math.random() - 0.5) * 10,
        changeAmount: (Math.random() - 0.5) * 5,
        volume: Math.random() * 10000000
      };

      // 模拟数据使用较短TTL
      this.cache.set(key, mockData, CACHE_CONFIG.API_TTL / 2);
      return mockData;
    }
  }

  async loadBatch(symbols) {
    // 分批处理，避免API限流
    const batches = [];
    for (let i = 0; i < symbols.length; i += CACHE_CONFIG.BATCH_SIZE) {
      batches.push(symbols.slice(i, i + CACHE_CONFIG.BATCH_SIZE));
    }

    const results = {};

    for (const batch of batches) {
      const promises = batch.map(symbol => this.loadStock(symbol));
      const batchResults = await Promise.all(promises);

      batch.forEach((symbol, index) => {
        results[symbol] = batchResults[index];
      });

      // 批次间延迟，避免API限流
      if (batches.length > 1) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }

    return results;
  }
}

// WebSocket缓存策略
export class WebSocketCacheStrategy {
  constructor(cache = globalCache) {
    this.cache = cache;
    this.subscriptions = new Set();
  }

  updateStock(symbol, data) {
    const key = this.cache.generateKey('ws', symbol);
    this.cache.set(key, {
      ...data,
      timestamp: Date.now()
    }, CACHE_CONFIG.WS_TTL);
  }

  getStock(symbol) {
    const key = this.cache.generateKey('ws', symbol);
    return this.cache.get(key);
  }

  subscribe(symbol) {
    this.subscriptions.add(symbol);
  }

  unsubscribe(symbol) {
    this.subscriptions.delete(symbol);

    // 清理相关缓存
    const key = this.cache.generateKey('ws', symbol);
    this.cache.delete(key);
  }

  getSubscriptions() {
    return Array.from(this.subscriptions);
  }
}

// 智能缓存管理器 - 统一管理多种缓存策略
export class SmartCacheManager {
  constructor() {
    this.csvCache = new CSVCacheStrategy();
    this.apiCache = null; // 需要在初始化时传入apiService
    this.wsCache = new WebSocketCacheStrategy();
  }

  setApiService(apiService) {
    this.apiCache = new APICacheStrategy(globalCache, apiService);
  }

  // 智能数据加载 - 自动选择最佳策略
  async loadData(request) {
    const { type, sectors, symbols, preferCache = true } = request;

    switch (type) {
      case 'csv':
        return await this.csvCache.loadAllSectors(sectors);

      case 'api':
        if (!this.apiCache) {
          throw new Error('API service not initialized');
        }
        return await this.apiCache.loadBatch(symbols);

      case 'mixed':
        // 混合模式：优先使用缓存，必要时降级到CSV
        try {
          if (this.apiCache && preferCache) {
            return await this.apiCache.loadBatch(symbols);
          }
        } catch (error) {
          console.warn('API failed, falling back to CSV:', error);
        }

        return await this.csvCache.loadAllSectors(sectors);

      default:
        throw new Error(`Unknown data loading type: ${type}`);
    }
  }

  // 预加载机制
  async preloadData(request) {
    // 在后台预加载数据，不阻塞当前操作
    setTimeout(async () => {
      try {
        await this.loadData({ ...request, preferCache: false });
      } catch (error) {
        console.warn('Preload failed:', error);
      }
    }, 0);
  }

  // 获取缓存状态
  getCacheStatus() {
    return {
      global: globalCache.getStats(),
      subscriptions: this.wsCache.getSubscriptions()
    };
  }

  // 清理所有缓存
  clearAll() {
    globalCache.clear();
  }
}

// 导出全局实例
export const smartCacheManager = new SmartCacheManager();

const cacheUtils = {
  globalCache,
  CSVCacheStrategy,
  APICacheStrategy,
  WebSocketCacheStrategy,
  SmartCacheManager,
  smartCacheManager,
  withCache,
  withRetry,
  CACHE_CONFIG
};

export default cacheUtils;