// 加载 public/phase-sets 下由 Node 脚本生成的照片组与 manifest
import type { GrayImage, PhaseCaseSpec } from '../lib/types';

export interface LoadedCaseAssets {
  spec: PhaseCaseSpec;
  frames: GrayImage[];
  /** 每张原始 PNG 的 objectURL（用于缩略图与下载） */
  urls: string[];
  basePath: string;
}

export interface PhaseManifest {
  spec: PhaseCaseSpec;
  generatedAt?: string;
  note?: string;
}

async function decodeGrayPng(url: string): Promise<{ image: GrayImage; blobUrl: string }> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`无法加载 ${url}（HTTP ${res.status}）`);
  const blob = await res.blob();
  const blobUrl = URL.createObjectURL(blob);
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(bitmap, 0, 0);
    const rgba = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
    const data = new Float32Array(bitmap.width * bitmap.height);
    for (let i = 0; i < data.length; i++) {
      // 生成的是灰度 PNG（R=G=B）；用亮度兜底
      data[i] = (rgba[i * 4] * 0.299 + rgba[i * 4 + 1] * 0.587 + rgba[i * 4 + 2] * 0.114) / 255;
    }
    return { image: { h: bitmap.height, w: bitmap.width, data }, blobUrl };
  } finally {
    bitmap.close();
  }
}

export async function loadCaseAssets(caseId: string): Promise<LoadedCaseAssets> {
  const basePath = `phase-sets/${caseId}`;
  const manifestRes = await fetch(`${basePath}/manifest.json`);
  if (!manifestRes.ok) throw new Error(`缺少 ${basePath}/manifest.json`);
  const manifest = (await manifestRes.json()) as PhaseManifest;
  const spec = manifest.spec;
  const frames: GrayImage[] = [];
  const urls: string[] = [];
  for (const meta of spec.frames) {
    const { image, blobUrl } = await decodeGrayPng(`${basePath}/frames/${meta.file}`);
    frames.push(image);
    urls.push(blobUrl);
  }
  return { spec, frames, urls, basePath };
}
