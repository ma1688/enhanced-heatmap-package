/**
 * 统一的股票热力图颜色映射工具
 * 基于用户提供的精确色阶(-3%到+3%)实现线性插值
 */

/**
 * 精确的颜色停止点定义
 * 基于Digital Color Meter精确提取的RGB值
 * 规则：跌/涨得越多，颜色越浅
 */
const COLOR_STOPS = [
  { threshold: -0.03, rgb: [206, 63, 77] },    // 浅红 (-3%) #CE3F4D 跌多→浅
  { threshold: -0.02, rgb: [143, 41, 50] },    // 中红 (-2%) #8F2932
  { threshold: -0.01, rgb: [77, 28, 34] },     // 深红 (-1%) #4D1C22 跌少→深
  { threshold: 0,     rgb: [142, 152, 171] },  // 蓝灰 (0%)  #8E98AB
  { threshold: 0.01,  rgb: [34, 60, 49] },     // 深绿 (1%)  #223C31 涨少→深
  { threshold: 0.02,  rgb: [51, 107, 81] },    // 中绿 (2%)  #336B51
  { threshold: 0.03,  rgb: [75, 165, 116] }    // 浅绿 (3%)  #4BA574 涨多→浅
];

/**
 * 获取区间映射颜色（阶梯函数，不插值）
 * @param {number} value - 变化百分比数字 (例如: -0.5 表示 -0.5%, 2 表示 2%)
 * @returns {string} RGB颜色值 (格式: "rgb(r, g, b)")
 */
export function getInterpolatedColor(value) {
  // 🔧 FIXED: 改用区间映射（阶梯函数），不再插值
  // 规则：跌/涨得越多，颜色越浅
  
  // 区间映射：
  if (value < -2) {
    // < -2% → 浅红 (跌多)
    return 'rgb(206, 63, 77)'; // #CE3F4D
  } else if (value <= -1) {
    // [-2%, -1%] → 中红 (包括-2%, -1.5%, -1%)
    return 'rgb(143, 41, 50)'; // #8F2932
  } else if (value < 0) {
    // (-1%, 0%) → 深红 (跌少) - 包括-0.5%, -0.1%等
    return 'rgb(77, 28, 34)'; // #4D1C22
  } else if (value === 0) {
    // 0% → 灰色
    return 'rgb(142, 152, 171)'; // #8E98AB
  } else if (value <= 1) {
    // (0%, 1%] → 深绿 (涨少) - 包括0.5%, 1%
    return 'rgb(34, 60, 49)'; // #223C31
  } else if (value <= 2) {
    // (1%, 2%] → 中绿 - 包括1.5%, 2%
    return 'rgb(51, 107, 81)'; // #336B51
  } else {
    // > 2% → 浅绿 (涨多)
    return 'rgb(75, 165, 116)'; // #4BA574
  }
}

/**
 * 兼容旧版API的颜色函数
 * @param {number} change - 变化百分比
 * @returns {string} 十六进制颜色值
 */
export function getStockColorHex(change) {
  const rgbColor = getInterpolatedColor(change);

  // 将 rgb(r, g, b) 转换为 #rrggbb
  const match = rgbColor.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
  if (match) {
    const r = parseInt(match[1]).toString(16).padStart(2, '0');
    const g = parseInt(match[2]).toString(16).padStart(2, '0');
    const b = parseInt(match[3]).toString(16).padStart(2, '0');
    return `#${r}${g}${b}`;
  }

  return '#808080'; // 备用灰色
}

/**
 * 获取颜色统计信息
 * @returns {object} 颜色映射统计
 */
export function getColorStats() {
  return {
    totalStops: COLOR_STOPS.length,
    range: {
      min: COLOR_STOPS[0].threshold * 100,
      max: COLOR_STOPS[COLOR_STOPS.length - 1].threshold * 100
    },
    stops: COLOR_STOPS.map(stop => ({
      threshold: stop.threshold * 100,
      rgb: stop.rgb,
      hex: getStockColorHex(stop.threshold * 100)
    }))
  };
}