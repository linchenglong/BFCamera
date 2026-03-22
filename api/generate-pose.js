/**
 * BF Camera - 姿势生成 API
 * 调用美团 AIGC 平台的 Gemini API 生成虚线人体轮廓姿势图
 */

const APP_ID = '1714214713921675303';
const BASE_URL = 'https://aigc.sankuai.com/v1/google/models';
const MODEL = 'gemini-3-pro-image-preview';

// 模型支持的列表
const SUPPORTED_MODELS = [
  'gemini-3-pro-image-preview',
  'gemini-2.5-flash-image',
  'gemini-3.1-flash-image-preview'
];

// 轮询配置
const POLL_INTERVAL = 5000; // 5秒
const MAX_POLL_TIME = 300000; // 5分钟

/**
 * 构建 API 请求 payload
 */
function buildPayload(prompt, aspectRatio = '3:4', imageSize = '2K') {
  return {
    contents: [
      {
        parts: [{ text: prompt }]
      }
    ],
    generationConfig: {
      responseModalities: ['TEXT', 'IMAGE'],
      imageConfig: {
        aspectRatio: aspectRatio,
        imageSize: imageSize
      }
    }
  };
}

/**
 * 构建带参考图的 payload
 */
function buildPayloadWithImage(prompt, imageData, aspectRatio = '3:4', imageSize = '2K') {
  // 解析 base64 数据
  let base64Data = imageData;
  let mimeType = 'image/jpeg';
  
  if (imageData.includes(',')) {
    const matches = imageData.match(/^data:(.+);base64,(.+)$/);
    if (matches) {
      mimeType = matches[1];
      base64Data = matches[2];
    }
  }

  return {
    contents: [
      {
        parts: [
          {
            inline_data: {
              mime_type: mimeType,
              data: base64Data
            }
          },
          { text: prompt }
        ]
      }
    ],
    generationConfig: {
      responseModalities: ['TEXT', 'IMAGE'],
      imageConfig: {
        aspectRatio: aspectRatio,
        imageSize: imageSize
      }
    }
  };
}

/**
 * 提交生成任务
 */
async function submitTask(payload) {
  const url = `${BASE_URL}/${MODEL}:imageGenerate`;
  
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${APP_ID}`
      },
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      throw new Error(`提交失败: ${response.status}`);
    }

    const taskId = await response.text();
    return taskId.trim().replace(/^"|"$/g, '');
  } catch (error) {
    console.error('提交任务失败:', error);
    return null;
  }
}

/**
 * 查询任务状态
 */
async function queryTask(taskId) {
  const url = `${BASE_URL}/${taskId}:imageGenerateQuery`;
  
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${APP_ID}`
      }
    });

    if (!response.ok) {
      throw new Error(`查询失败: ${response.status}`);
    }

    return await response.json();
  } catch (error) {
    console.error('查询任务失败:', error);
    return null;
  }
}

/**
 * 从响应中提取图片 URL
 */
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
          const url = inlineData.data || '';
          if (url) {
            return url;
          }
        }
      }
    }
  } catch (error) {
    console.error('提取图片 URL 失败:', error);
  }
  return null;
}

/**
 * 生成姿势建议图片
 */
async function generatePoseImage(imageData) {
  // 构建生成虚线人体轮廓的 Prompt
  const prompt = `请分析这张照片的场景，生成一张与原图相同比例的图片。
图片内容为：一个虚线勾勒的人体轮廓示意图，展示在该场景下适合的拍照姿势。

要求：
1. 人体轮廓使用虚线（dashed line）勾勒，线条清晰、颜色醒目（如白色或亮色）
2. 轮廓要清晰展示站姿的具体姿态，包括身体朝向、手臂位置、腿部姿势
3. 背景保持透明
4. 人体比例自然协调，姿势美观大方
5. 根据场景特点，推荐最合适的姿势（如户外全身站姿、室内半身等）

请生成一张专业的姿势参考图，帮助用户拍出好看的照片。`;

  // 根据图片数据构建请求
  const payload = imageData 
    ? buildPayloadWithImage(prompt, imageData)
    : buildPayload(prompt);

  // 提交任务
  const taskId = await submitTask(payload);
  if (!taskId) {
    throw new Error('提交生成任务失败');
  }

  console.log('任务已提交:', taskId);

  // 轮询等待结果
  const startTime = Date.now();
  while (Date.now() - startTime < MAX_POLL_TIME) {
    await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL));
    
    const result = await queryTask(taskId);
    if (!result) {
      continue;
    }

    const status = result.status;
    
    if (status === 1) {
      // 成功
      const imageUrl = extractImageUrl(result);
      if (imageUrl) {
        return imageUrl;
      } else {
        throw new Error('成功状态但未找到图片 URL');
      }
    } else if (status === 2000) {
      // 失败
      throw new Error(result.message || '任务执行失败');
    } else if (status === 0) {
      // 进行中
      const elapsed = Math.floor((Date.now() - startTime) / 1000);
      console.log(`生成中... 已等待 ${elapsed} 秒`);
    }
  }

  throw new Error('生成超时');
}

/**
 * Vercel Serverless Function 入口
 */
export default async function handler(req, res) {
  // 设置 CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  // 处理预检请求
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  // 只接受 POST 请求
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { image } = req.body;

    if (!image) {
      return res.status(400).json({ error: '缺少图片数据' });
    }

    console.log('开始生成姿势建议...');

    // 调用生成函数
    const poseImageUrl = await generatePoseImage(image);

    console.log('姿势图片生成成功:', poseImageUrl);

    // 返回图片 URL
    return res.status(200).json({
      success: true,
      poseImage: poseImageUrl
    });

  } catch (error) {
    console.error('生成姿势失败:', error);
    return res.status(500).json({
      error: '生成姿势失败',
      message: error.message
    });
  }
}
