#!/usr/bin/env python3
"""
背景去除脚本 - 将生成的姿势图处理成透明背景
只保留白色/亮色的姿势轮廓线条
"""

import sys
import base64
import io
import cv2
import numpy as np
from PIL import Image

def remove_background_keep_lines(image_data):
    """
    处理图片：去除背景，只保留白色/亮色线条
    输入：base64 编码的图片
    输出：base64 编码的 PNG（透明背景）
    """
    # 解码 base64
    if ',' in image_data:
        image_data = image_data.split(',')[1]
    
    img_bytes = base64.b64decode(image_data)
    nparr = np.frombuffer(img_bytes, np.uint8)
    img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
    
    if img is None:
        raise ValueError("无法解析图片")
    
    # 转换为 RGB
    img_rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
    
    # 转换为 HSV 以便分离亮色线条
    img_hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    
    # 获取亮度通道
    h, s, v = cv2.split(img_hsv)
    
    # 提取亮色区域（白色线条通常是高亮度）
    # 亮度阈值 - 越高越亮的部分会被保留
    _, bright_mask = cv2.threshold(v, 200, 255, cv2.THRESH_BINARY)
    
    # 对亮度图做边缘检测，增强线条
    edges = cv2.Canny(v, 50, 150)
    
    # 膨胀边缘使线条更明显
    kernel = np.ones((2, 2), np.uint8)
    edges_dilated = cv2.dilate(edges, kernel, iterations=1)
    
    # 结合亮色区域和边缘
    combined = cv2.bitwise_or(bright_mask, edges_dilated)
    
    # 再次膨胀让线条更清晰
    combined = cv2.dilate(combined, kernel, iterations=1)
    
    # 形态学操作去噪
    combined = cv2.morphologyEx(combined, cv2.MORPH_CLOSE, kernel)
    
    # 创建 RGBA 图像
    img_rgba = cv2.cvtColor(img, cv2.COLOR_BGR2RGBA)
    
    # 设置 alpha 通道：线条区域不透明，其他区域透明
    alpha = combined
    img_rgba[:, :, 3] = alpha
    
    # 将线条变为纯白色（更清晰）
    # 只对有 alpha 的像素操作
    mask_3ch = cv2.merge([alpha, alpha, alpha, alpha])
    white_overlay = np.zeros_like(img_rgba)
    white_overlay[:] = [255, 255, 255, 255]  # 纯白色线条
    
    # 合成：在线条区域显示白色
    result = np.where(mask_3ch > 0, white_overlay, img_rgba)
    result[:, :, 3] = alpha  # 保持 alpha
    
    # 转换为 PIL Image 并保存为 PNG
    result_rgb = cv2.cvtColor(result, cv2.COLOR_RGBA2BGRA)
    pil_img = Image.fromarray(cv2.cvtColor(result_rgb, cv2.COLOR_BGRA2RGBA))
    
    # 保存到 bytes
    output_buffer = io.BytesIO()
    pil_img.save(output_buffer, format='PNG')
    output_bytes = output_buffer.getvalue()
    
    # 返回 base64
    return base64.b64encode(output_bytes).decode('utf-8')


def process_simple(image_data):
    """
    简化版处理：直接提取亮色部分作为线条
    """
    # 解码
    if ',' in image_data:
        image_data = image_data.split(',')[1]
    
    img_bytes = base64.b64decode(image_data)
    nparr = np.frombuffer(img_bytes, np.uint8)
    img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
    
    if img is None:
        raise ValueError("无法解析图片")
    
    # 转灰度
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    
    # 高斯模糊去噪
    blurred = cv2.GaussianBlur(gray, (3, 3), 0)
    
    # 自适应阈值提取线条（对光照变化更鲁棒）
    # 提取亮色区域
    _, bright = cv2.threshold(blurred, 200, 255, cv2.THRESH_BINARY)
    
    # 边缘检测
    edges = cv2.Canny(blurred, 30, 100)
    
    # 结合亮色和边缘
    combined = cv2.bitwise_or(bright, edges)
    
    # 膨胀使线条更粗
    kernel = np.ones((3, 3), np.uint8)
    combined = cv2.dilate(combined, kernel, iterations=1)
    
    # 创建透明背景的白色线条图
    h, w = combined.shape
    rgba = np.zeros((h, w, 4), dtype=np.uint8)
    
    # 白色线条
    rgba[combined > 0] = [255, 255, 255, 255]  # RGBA
    
    # 转为 PNG
    pil_img = Image.fromarray(rgba, 'RGBA')
    output_buffer = io.BytesIO()
    pil_img.save(output_buffer, format='PNG')
    
    return base64.b64encode(output_buffer.getvalue()).decode('utf-8')


if __name__ == '__main__':
    if len(sys.argv) < 2:
        print("用法: python3 remove_background.py <base64_image_data>")
        sys.exit(1)
    
    image_data = sys.argv[1]
    
    try:
        # 使用简化版处理
        result = process_simple(image_data)
        # 输出 data URI
        print(f"data:image/png;base64,{result}")
    except Exception as e:
        print(f"Error: {e}", file=sys.stderr)
        sys.exit(1)
