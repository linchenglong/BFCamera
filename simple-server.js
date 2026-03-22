const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');

const PORT = 3000;

// 美团 AIGC 配置
const APP_ID = '1714214713921675303';
const BASE_URL = 'https://aigc.sankuai.com/v1/google/models';
const MODEL = 'gemini-3-pro-image-preview';

// MIME 类型
const mimeTypes = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg'
};

// 提取图片 URL
function extractImageUrl(result) {
  try {
    const data = result.data || result;
    const candidates = data.candidates || [];

    for (const candidate of candidates) {
      const content = candidate.content || {};
      const parts = content.parts || [];

      for (const part of parts) {
        const inlineData = part.inlineData || part.inline_data || {};
        const mimeType = inlineData.mimeType || inlineData.mime_type || '';

        if (mimeType.startsWith('image/')) {
          return inlineData.data || '';
        }
      }
    }
  } catch (e) {
    console.error('提取图片失败:', e);
  }
  return null;
}

// 发送 HTTPS 请求
function httpsRequest(url, options, body) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve({ status: res.statusCode, data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

// 调用 Python 处理背景去除
function processWithPython(imageData) {
  return new Promise((resolve, reject) => {
    const scriptPath = path.join(__dirname, 'remove_background.py');
    const proc = exec(`python3 "${scriptPath}" "${imageData}"`, (error, stdout, stderr) => {
      if (error) {
        console.error('Python 处理错误:', error);
        reject(error);
        return;
      }
      if (stderr) {
        console.error('Python stderr:', stderr);
      }
      resolve(stdout.trim());
    });
    // 增加超时
    proc.on('close', () => {});
  });
}

// 处理 API 请求
async function handleApiRequest(req, res) {
  // CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return;
  }

  if (req.method !== 'POST') {
    res.writeHead(405);
    res.end(JSON.stringify({ error: 'Method not allowed' }));
    return;
  }

  let body = '';
  req.on('data', chunk => body += chunk);
  req.on('end', async () => {
    try {
      console.log('收到 API 请求');
      const { image } = JSON.parse(body);
      
      if (!image) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: '缺少图片数据' }));
        return;
      }

      // 解析 base64
      let base64Data = image;
      if (image.includes(',')) {
        base64Data = image.split(',')[1];
      }

      // 构建优化的 Prompt - 强调只要姿势轮廓，透明背景
      const prompt = `Generate a POSE REFERENCE IMAGE with the following requirements:

IMPORTANT: This is for AR overlay - ONLY the pose outline should be visible, everything else must be TRANSPARENT.

【What to Generate】
A simple female figure outline showing the suggested photo pose for this scene.

【Style Requirements】
1. Draw ONLY a human body outline/silhouette using WHITE DASHED LINES
2. The body outline should show: head, torso, arms, legs position
3. Use thick, clearly visible dashed lines (not solid lines)
4. The pose should be natural and elegant, suitable for young women
5. Consider the scene: street, nature, building, or indoor environment

【CRITICAL - Background】
- Background MUST be completely TRANSPARENT (alpha = 0)
- NO blur, NO colors, NO gradient, NO scene elements in background
- ONLY the dashed body outline should be visible
- The image will be overlaid on a live camera feed

【Output】
- PNG format with transparency
- White dashed line drawing on transparent background
- Just the pose outline, nothing else

Generate this pose reference overlay image now.`;
      // 构建 API payload
      const payload = {
        contents: [{
          parts: [
            { inline_data: { mime_type: 'image/jpeg', data: base64Data } },
            { text: prompt }
          ]
        }],
        generationConfig: {
          responseModalities: ['TEXT', 'IMAGE'],
          imageConfig: { aspectRatio: '3:4', imageSize: '2K' }
        }
      };

      console.log('提交生成任务...');
      
      // 提交任务
      const submitResult = await httpsRequest(
        `${BASE_URL}/${MODEL}:imageGenerate`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${APP_ID}`
          }
        },
        JSON.stringify(payload)
      );

      if (submitResult.status !== 200) {
        throw new Error('提交任务失败: ' + submitResult.status);
      }

      const taskId = submitResult.data.trim().replace(/^"|"$/g, '');
      console.log('任务ID:', taskId);

      // 轮询结果
      let poseImageUrl = null;
      const maxTime = 300000; // 5分钟
      const startTime = Date.now();

      while (!poseImageUrl && Date.now() - startTime < maxTime) {
        await new Promise(r => setTimeout(r, 5000));
        
        const queryResult = await httpsRequest(
          `${BASE_URL}/${taskId}:imageGenerateQuery`,
          { headers: { 'Authorization': `Bearer ${APP_ID}` } }
        );

        const result = JSON.parse(queryResult.data);
        console.log('状态:', result.status);

        if (result.status === 1) {
          poseImageUrl = extractImageUrl(result);
          if (!poseImageUrl) {
            throw new Error('成功但未找到图片');
          }
        } else if (result.status === 2000) {
          throw new Error(result.message || '任务失败');
        }
      }

      if (!poseImageUrl) {
        throw new Error('生成超时');
      }

      console.log('生成成功，开始处理背景去除...');
      console.log('原始图片 URL:', poseImageUrl.substring(0, 50) + '...');

      // 调用 Python 处理背景
      try {
        let imageData;
        
        if (poseImageUrl.startsWith('http')) {
          // 下载图片
          console.log('下载图片...');
          const imgResult = await new Promise((resolve, reject) => {
            https.get(poseImageUrl, (imgRes) => {
              const chunks = [];
              imgRes.on('data', chunk => chunks.push(chunk));
              imgRes.on('end', () => resolve(Buffer.concat(chunks)));
            }).on('error', reject);
          });
          imageData = 'data:image/png;base64,' + imgResult.toString('base64');
          console.log('图片下载完成，大小:', imgResult.length);
        } else {
          imageData = 'data:image/png;base64,' + poseImageUrl;
        }

        const processedImage = await processWithPython(imageData);
        console.log('背景处理完成');

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, poseImage: processedImage }));
      } catch (processError) {
        console.error('背景处理失败，返回原图:', processError.message);
        // 如果处理失败，直接返回原始 URL
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, poseImage: poseImageUrl }));
      }
    } catch (error) {
      console.error('API 错误:', error);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: error.message }));
    }
  });
}

// 主服务器
const server = http.createServer((req, res) => {
  console.log('请求:', req.url);
  
  // API 路由
  if (req.url.startsWith('/api/')) {
    handleApiRequest(req, res);
    return;
  }

  // 静态文件
  let filePath = req.url.split('?')[0];
  if (filePath === '/') filePath = '/index.html';
  
  const fullPath = path.join(__dirname, filePath);
  const ext = path.extname(filePath);
  
  fs.readFile(fullPath, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end('Not Found: ' + filePath);
      return;
    }
    res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'text/plain' });
    res.end(data);
  });
});

server.listen(PORT, () => {
  console.log('========================================');
  console.log('  BF Camera 服务器已启动');
  console.log('  访问: http://localhost:' + PORT);
  console.log('========================================');
});
