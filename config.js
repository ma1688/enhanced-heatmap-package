/**
 * 应用配置文件
 * 动态检测API地址，支持本地和局域网访问
 */

/**
 * 获取API基础URL
 * @returns {string} API基础URL（不含/api后缀）
 */
export const getApiBaseUrl = () => {
  // 如果是localhost访问，使用localhost
  if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
    return 'http://localhost:5001';
  }
  // 否则使用当前访问的IP地址
  return `http://${window.location.hostname}:5001`;
};

/**
 * 获取API完整URL（含/api路径）
 * @returns {string} API完整URL
 */
export const getApiUrl = () => {
  return `${getApiBaseUrl()}/api`;
};

/**
 * 获取WebSocket连接URL
 * @returns {string} WebSocket连接URL
 */
export const getWebSocketUrl = () => {
  return getApiBaseUrl();
};

// 导出配置对象
export const config = {
  apiBaseUrl: getApiBaseUrl(),
  apiUrl: getApiUrl(),
  webSocketUrl: getWebSocketUrl()
};

export default config;
