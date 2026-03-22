/**
 * BF Camera 本地开发服务器
 * 同时提供静态文件和 API 服务
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');

// ── 读取 .env 配置文件（不依赖 dotenv，Node.js 原生实现）──
function loadEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) {
    console.warn('⚠️  未找到 .env 文件，请复制 .env.example 并填入配置');
    return;
  }
  const lines = fs.readFileSync(envPath, 'utf8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (key && !(key in process.env)) {
      process.env[key] = val;
    }
  }
}
loadEnv();

// 生成图片存储目录
const GENERATED_IMAGES_DIR = path.join(__dirname, 'generated_images');
if (!fs.existsSync(GENERATED_IMAGES_DIR)) {
  fs.mkdirSync(GENERATED_IMAGES_DIR, { recursive: true });
  console.log('已创建图片存储目录:', GENERATED_IMAGES_DIR);
}

const HTTP_PORT  = parseInt(process.env.HTTP_PORT  || '3001', 10);
const HTTPS_PORT = parseInt(process.env.HTTPS_PORT || '3443', 10);

// 获取本机局域网 IP
function getLocalIP() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return '127.0.0.1';
}

// 读取 HTTPS 证书（若不存在则只启动 HTTP）
let sslOptions = null;
const certDir = path.join(__dirname, 'cert');
const certPath = path.join(certDir, 'cert.pem');
const keyPath  = path.join(certDir, 'key.pem');
if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
  sslOptions = {
    cert: fs.readFileSync(certPath),
    key:  fs.readFileSync(keyPath),
  };
}

// 美团 AIGC 配置（从 .env 读取）
const APP_ID   = process.env.AIGC_APP_ID   || '';
const BASE_URL = process.env.AIGC_BASE_URL || '';
const MODEL    = process.env.AIGC_MODEL    || '';

if (!APP_ID || !BASE_URL || !MODEL) {
  console.error('❌  缺少必要的 AIGC 配置，请检查 .env 文件中的 AIGC_APP_ID / AIGC_BASE_URL / AIGC_MODEL');
  process.exit(1);
}

// MIME 类型
const MIME_TYPES = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

/**
 * 从 URL 下载图片，返回 { buffer, mimeType }
 * API 返回的 inlineData.data 实际上是一个 S3 图片 URL，不是 base64
 * @param {string} imageUrl  图片 URL
 * @param {string} fallbackMimeType  API 响应中 inlineData.mimeType 字段（作为 fallback）
 */
function downloadImageFromUrl(imageUrl, fallbackMimeType = 'image/png') {
  return new Promise((resolve, reject) => {
    const urlModule = imageUrl.startsWith('https') ? https : http;
    urlModule.get(imageUrl, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(`下载图片失败: HTTP ${res.statusCode}`));
        return;
      }
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const buffer = Buffer.concat(chunks);

        // S3 有时返回 application/octet-stream，优先用 API 的 mimeType
        const contentType = res.headers['content-type'] || '';
        let mimeType = fallbackMimeType;
        if (contentType && !contentType.includes('octet-stream') && !contentType.includes('xml')) {
          mimeType = contentType.split(';')[0].trim();
        }

        // 通过文件头魔数确认格式
        if (buffer.slice(0, 4).toString('hex') === '89504e47') {
          mimeType = 'image/png';
        } else if (buffer.slice(0, 2).toString('hex') === 'ffd8') {
          mimeType = 'image/jpeg';
        }

        console.log(`图片下载成功: ${imageUrl.substring(0, 80)}... 大小: ${buffer.length} bytes, mimeType: ${mimeType}`);
        resolve({ buffer, mimeType });
      });
      res.on('error', reject);
    }).on('error', reject);
  });
}

/**
 * 从响应中提取图片信息
 * 注意：inlineData.data 可能是 URL（S3 链接）或 base64 字符串
 * 通过检查是否以 http 开头来区分
 */
function extractImageInfo(result) {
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
          const dataValue = inlineData.data || '';
          if (dataValue) {
            return { dataValue, mimeType };
          }
        }
      }
    }
  } catch (error) {
    console.error('提取图片信息失败:', error);
  }
  return null;
}

/**
 * 保存图片 buffer 到磁盘
 */
function saveImageBuffer(buffer, mimeType = 'image/png') {
  try {
    const ext = mimeType.split('/')[1].replace('jpeg', 'jpg') || 'png';
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `pose_${timestamp}.${ext}`;
    const filepath = path.join(GENERATED_IMAGES_DIR, filename);
    fs.writeFileSync(filepath, buffer);
    console.log('图片已保存到:', filepath, `(${buffer.length} bytes)`);
    return filename;
  } catch (err) {
    console.error('保存图片失败:', err);
    return null;
  }
}

// 调用 Gemini API 提交任务
async function generatePoseImage(imageData) {
  let base64Data = imageData;
  let mimeType = 'image/jpeg';

  if (imageData.includes(',')) {
    const matches = imageData.match(/^data:(.+);base64,(.+)$/);
    if (matches) {
      mimeType = matches[1];
      base64Data = matches[2];
    }
  }

  const prompt = `Please analyze this photo's scene and generate a pose reference image for a young woman.

Requirements:
1. Draw a FEMALE figure silhouette using dashed white lines on a pure black (#000000) background
2. The woman's pose should be elegant and photogenic — suitable for the scene in the photo (e.g. outdoor full-body, indoor half-body, etc.)
3. Show a naturally beautiful feminine pose: slight S-curve body, one leg slightly forward or crossed, hands positioned gracefully (e.g. one hand on hip, touching hair, or holding an item)
4. Include clear body details: head tilt direction, shoulder angle, arm positions, hip pose, leg stance
5. White dashed lines only, pure black background — no other colors, no background scenery, no text
6. The figure should be centered and fill most of the image vertically
7. Pose should look natural, stylish and flattering for a young woman

Generate a professional female pose guide to help the user take beautiful photos.`;

  const payload = {
    contents: [{
      parts: [
        { inline_data: { mime_type: mimeType, data: base64Data } },
        { text: prompt }
      ]
    }],
    generationConfig: {
      responseModalities: ['TEXT', 'IMAGE'],
      imageConfig: { aspectRatio: '3:4', imageSize: '2K' }
    }
  };

  return new Promise((resolve, reject) => {
    const postData = JSON.stringify(payload);

    const req = https.request(`${BASE_URL}/${MODEL}:imageGenerate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${APP_ID}`
      }
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        const taskId = data.trim().replace(/^"|"$/g, '');
        console.log('任务已提交, taskId:', taskId);
        resolve(taskId);
      });
    });

    req.on('error', reject);
    req.write(postData);
    req.end();
  });
}

// 轮询任务结果，返回图片的 base64 字符串
async function pollTaskResult(taskId) {
  const maxPollTime = 300000; // 5分钟
  const pollInterval = 5000;  // 5秒
  const startTime = Date.now();

  return new Promise((resolve, reject) => {
    const poll = () => {
      if (Date.now() - startTime > maxPollTime) {
        reject(new Error('生成超时'));
        return;
      }

      https.get(`${BASE_URL}/${taskId}:imageGenerateQuery`, {
        headers: { 'Authorization': `Bearer ${APP_ID}` }
      }, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', async () => {
          try {
            const result = JSON.parse(data);
            const status = result.status;

            console.log('任务状态:', status);

            if (status === 1) {
              // 成功 - 提取图片信息
              const imageInfo = extractImageInfo(result);
              if (!imageInfo) {
                reject(new Error('成功但未找到图片数据'));
                return;
              }

              const { dataValue, mimeType } = imageInfo;
              console.log('图片数据类型检测: dataValue前50字符:', dataValue.substring(0, 50));

              let imageBuffer;
              let finalMimeType = mimeType;

              if (dataValue.startsWith('http://') || dataValue.startsWith('https://')) {
                // dataValue 是 URL，需要下载
                console.log('检测到图片 URL，开始下载...');
                try {
                  const downloaded = await downloadImageFromUrl(dataValue, mimeType);
                  imageBuffer = downloaded.buffer;
                  finalMimeType = downloaded.mimeType || mimeType;
                } catch (downloadErr) {
                  reject(new Error(`下载图片失败: ${downloadErr.message}`));
                  return;
                }
              } else {
                // dataValue 是 base64 字符串，直接解码
                console.log('检测到 base64 数据，直接解码...');
                imageBuffer = Buffer.from(dataValue, 'base64');
              }

              // 保存到磁盘
              const savedFilename = saveImageBuffer(imageBuffer, finalMimeType);
              if (savedFilename) {
                console.log('图片已持久化存储为:', savedFilename);
              }

              // 转换为 base64 返回给前端
              const base64Result = imageBuffer.toString('base64');
              const mimeForFrontend = finalMimeType.split(';')[0]; // 去掉可能的参数
              resolve({ base64: base64Result, mimeType: mimeForFrontend });

            } else if (status === 2000) {
              reject(new Error(result.message || '任务失败'));
            } else {
              // 继续轮询（status 0 = 排队中, -1 = 处理中, 等）
              const elapsed = Math.floor((Date.now() - startTime) / 1000);
              console.log(`生成中... 已等待 ${elapsed}s, status=${status}`);
              setTimeout(poll, pollInterval);
            }
          } catch (e) {
            console.error('解析响应失败:', e);
            setTimeout(poll, pollInterval);
          }
        });
      }).on('error', (e) => {
        console.error('轮询错误:', e.message);
        setTimeout(poll, pollInterval);
      });
    };

    poll();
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
      const { image } = JSON.parse(body);

      if (!image) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: '缺少图片数据' }));
        return;
      }

      console.log('开始生成姿势建议...');

      // 提交任务
      const taskId = await generatePoseImage(image);

      // 轮询结果（自动处理 URL 下载和 base64 转换）
      const { base64, mimeType } = await pollTaskResult(taskId);

      console.log(`姿势图片处理完成, 大小: ${base64.length} chars, mimeType: ${mimeType}`);

      // 返回完整的 data URI 给前端
      const dataUri = `data:${mimeType};base64,${base64}`;
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, poseImage: dataUri }));

    } catch (error) {
      console.error('生成失败:', error);
      res.writeHead(500);
      res.end(JSON.stringify({ error: error.message }));
    }
  });
}

// 请求处理函数（HTTP 和 HTTPS 共用）
function requestHandler(req, res) {
  const protocol = req.socket.encrypted ? 'https' : 'http';
  const host = req.headers.host || `localhost:${HTTP_PORT}`;
  const url = new URL(req.url, `${protocol}://${host}`);

  // API 路由
  if (url.pathname === '/api/generate-pose') {
    handleApiRequest(req, res);
    return;
  }

  // 静态文件服务（支持 cleanUrls：/camera → /camera.html）
  let filePath = url.pathname === '/' ? '/index.html' : url.pathname;
  filePath = path.join(__dirname, filePath);

  // 如果路径没有扩展名且文件不存在，尝试加 .html 后缀
  if (!fs.existsSync(filePath) && !path.extname(filePath)) {
    filePath = filePath + '.html';
  }

  // 检查文件是否存在
  if (!fs.existsSync(filePath)) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }

  // 读取并返回文件
  const ext = path.extname(filePath);
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(500);
      res.end('Server Error');
      return;
    }

    res.writeHead(200, { 'Content-Type': contentType });
    res.end(data);
  });
}

// ── 启动 HTTP 服务（本机 localhost 调试用）──
const httpServer = http.createServer(requestHandler);
httpServer.listen(HTTP_PORT, () => {
  const localIP = getLocalIP();
  let msg = `
===========================================
  BF Camera 本地开发服务器已启动

  本机访问 (HTTP):   http://localhost:${HTTP_PORT}
`;

  if (sslOptions) {
    msg += `  手机访问 (HTTPS):  https://${localIP}:${HTTPS_PORT}\n`;
    msg += `\n  ⚠️  手机首次访问需忽略证书警告：\n`;
    msg += `      iOS Safari: 点"高级"→"继续前往"\n`;
    msg += `      Android Chrome: 点"高级"→"继续访问"\n`;
  } else {
    msg += `  ⚠️  未找到 cert/ 证书，HTTPS 未启动\n`;
  }

  msg += `\n  图片存储: ${GENERATED_IMAGES_DIR}\n`;
  msg += `  按 Ctrl+C 停止服务器\n`;
  msg += `===========================================`;
  console.log(msg);
});

// ── 启动 HTTPS 服务（手机访问用）──
if (sslOptions) {
  const httpsServer = https.createServer(sslOptions, requestHandler);
  httpsServer.listen(HTTPS_PORT, '0.0.0.0', () => {
    // 启动信息已在 HTTP 服务器回调中打印
  });
}
