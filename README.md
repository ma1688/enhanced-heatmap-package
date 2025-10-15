# Enhanced Heatmap Package

这是一个包含增强版热力图功能及其所有依赖的完整包。

## 包含文件

### 主要组件
- `EnhancedAllSectorsHeatmap.js` - 增强版热力图主组件

### 核心依赖
- `config.js` - 应用配置文件
- `contexts/DataContext.js` - 数据上下文
- `utils/colorUtils.js` - 颜色工具模块
- `services/stockDataService.js` - 股票数据服务
- `utils/cacheUtils.js` - 缓存工具

### 功能特性

1. **数据源整合**
   - 支持CSV文件、API和WebSocket多种数据源
   - 智能缓存机制，提升性能
   - 实时数据更新

2. **可视化功能**
   - D3.js Treemap布局
   - 支持板块详细视图和总览视图
   - 智能颜色映射（-3%到+3%）
   - 实时价格更新动画

3. **交互功能**
   - 鼠标悬停显示详情
   - 点击板块进入详细视图
   - 实时数据源切换
   - 自动刷新控制

4. **性能优化**
   - 批量数据加载
   - RequestAnimationFrame优化
   - 增量更新机制
   - 内存管理

## 依赖项

- React 18.3.1
- D3.js 7.9.0
- Socket.io Client 4.7.5

## 使用方法

1. 在React应用中导入组件：
```javascript
import EnhancedAllSectorsHeatmap from './EnhancedAllSectorsHeatmap.js';
```

2. 确保数据上下文Provider已包装：
```javascript
import { DataContextProvider } from './contexts/DataContext.js';

function App() {
  return (
    <DataContextProvider>
      <EnhancedAllSectorsHeatmap />
    </DataContextProvider>
  );
}
```

## 数据源配置

组件支持多种数据源：
- CSV文件数据
- REST API数据
- WebSocket实时数据
- 自定义板块数据

通过`config.js`文件配置API端点地址。

## 自定义配置

- 修改`config.js`中的API地址
- 在`colorUtils.js`中调整颜色映射
- 在`stockDataService.js`中配置数据获取逻辑