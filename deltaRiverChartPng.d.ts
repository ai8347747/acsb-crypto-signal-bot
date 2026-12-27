import type { DeltaRiverBonusResult } from './deltaRiverBonus.js';

export function renderDeltaRiverSignalPng(params: {
  pair?: string;
  symbol?: string;
  timeframe?: string;
  direction?: string;
  leverage?: number;
  entryPrice: number;
  tpPrice: number;
  slPrice: number;
  baseScore: number;
  finalScore: number;
  klines?: any[];
  deltaRiverBonus?: DeltaRiverBonusResult | null;
  shadowMode?: boolean;
}): Buffer;

export function renderDeltaRiverSignalPngDataUrl(params: {
  pair?: string;
  symbol?: string;
  timeframe?: string;
  direction?: string;
  leverage?: number;
  entryPrice: number;
  tpPrice: number;
  slPrice: number;
  baseScore: number;
  finalScore: number;
  klines?: any[];
  deltaRiverBonus?: DeltaRiverBonusResult | null;
}): string;
