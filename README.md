# BF Camera

帮助情侣拍出最美照片的 H5 应用。

## 功能

- 📸 实时相机预览
- 🤖 AI 智能分析场景，生成姿势建议
- 👤 虚线人体轮廓叠加显示
- 💾 拍照保存

## 技术栈

- **前端**: 原生 JavaScript + CSS（零依赖）
- **后端**: Vercel Serverless Functions
- **AI**: 美团 AIGC 平台 Gemini API

## 本地开发

```bash
# 安装 Vercel CLI
npm install -g vercel

# 启动开发服务器
vercel dev
```

访问 http://localhost:3000

## 部署

```bash
# 部署到 Vercel
vercel --prod
```

## 使用流程

1. 打开应用，点击「开始拍照」
2. 进入相机预览页面
3. 点击「获取姿势建议」
4. 等待 AI 生成虚线人体轮廓
5. 对照轮廓调整姿势
6. 点击拍照按钮完成拍摄
7. 保存照片到本地

## 项目结构

```
BFCamera/
├── index.html          # 首页
├── camera.html         # 相机页面
├── api/
│   └── generate-pose.js # 姿势生成 API
├── vercel.json         # Vercel 配置
├── package.json        # 项目配置
└── README.md           # 说明文档
```
