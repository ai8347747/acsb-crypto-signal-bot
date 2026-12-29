import React, { useEffect, useRef, useState, useMemo } from 'react';
import {
  createChart,
  createSeriesMarkers,
  CandlestickSeries,
  LineSeries,
  HistogramSeries,
  BaselineSeries,
  ColorType,
  LineStyle,
  IChartApi,
  ISeriesApi,
  ISeriesMarkersPluginApi,
  UTCTimestamp,
  Time
} from 'lightweight-charts';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Radio,
  RefreshCw,
  ShieldAlert,
  AlertTriangle,
  CheckCircle2,
  Sliders,
  Sparkles,
  TrendingUp,
  Zap
} from 'lucide-react';
import {
  IndicatorConfig,
  IndicatorId,
  IndicatorPerformanceSummary,
  FailedSignalPostMortem,
  AutoTuneLogEntry,
  KlineBar,
  ObiEngineTelemetry,
  SuperTenPayload,
  SUPER_TEN_IDS,
  DEFAULT_INDICATORS,
  calcEmaSeries,
  calcSupertrendSeries,
  calcRsiAt,
  computeIndicatorTelemetryFromKlines,
  runQuickBacktest
} from '../services/indicatorEngine';
import type { Quant65EvaluationResult } from '../engine/quant65Engine';
import { SyncedSignalItem, formatDynamicPrice } from '../context/SignalSyncContext';

interface IndicatorDetailViewProps {
  indicator: IndicatorConfig;
  allIndicators: IndicatorConfig[];
  initialSymbol: string;
  activeSignalForSymbol?: SyncedSignalItem | null;
  performance?: IndicatorPerformanceSummary;
  postMortems: FailedSignalPostMortem[];
  autoTuneLogs: AutoTuneLogEntry[];
  btcGuardActive: boolean;
  btc5mMovePct: number;
  quant65?: Quant65EvaluationResult | null;
  obiEngine?: ObiEngineTelemetry | null;
  superTen?: SuperTenPayload | null;
  onObiUpdate?: (data: ObiEngineTelemetry) => void;
  onSuperTenUpdate?: (data: SuperTenPayload) => void;
  onSelectIndicator: (id: IndicatorId) => void;
  onToggleEnabled: (id: IndicatorId) => void;
  onSaveTuning: (
    id: IndicatorId,
    updates: {
      lengthPeriod: number;
      minVolumeMultiplier: number;
      smoothing: number;
      voteMultiplier: number;
    }
  ) => void;
  onClose: () => void;
}

const CHART_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'SUIUSDT'];
const CHART_TIMEFRAMES = ['1m', '5m', '15m', '1h', '4h', '1d'] as const;
type ChartTimeframe = (typeof CHART_TIMEFRAMES)[number];
type DetailTab = 'logic' | 'tune' | 'history';

export const IndicatorLiveChartModal: React.FC<IndicatorDetailViewProps> = ({
  indicator,
  allIndicators,
  initialSymbol,
  activeSignalForSymbol,
  performance,
  postMortems,
  autoTuneLogs,
  btcGuardActive,
  btc5mMovePct,
  quant65 = null,
  obiEngine = null,
  superTen = null,
  onObiUpdate,
  onSuperTenUpdate,
  onSelectIndicator,
  onToggleEnabled,
  onSaveTuning,
  onClose
}) => {
  const [symbol, setSymbol] = useState<string>(initialSymbol || 'BTCUSDT');
  const [timeframe, setTimeframe] = useState<ChartTimeframe>('15m');
  const [activeTab, setActiveTab] = useState<DetailTab>('tune');
  const [klines, setKlines] = useState<KlineBar[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [wsStatus, setWsStatus] = useState<'connecting' | 'binance' | 'binance_futures' | 'bybit' | 'error'>('connecting');
  const [chartError, setChartError] = useState<string | null>(null);
  const [saveToast, setSaveToast] = useState<string | null>(null);
  const [backtestTrigger, setBacktestTrigger] = useState<number>(0);
  const [liveObi, setLiveObi] = useState<ObiEngineTelemetry | null>(obiEngine);
  const [liveSuperTen, setLiveSuperTen] = useState<SuperTenPayload | null>(superTen);
  const [obiSource, setObiSource] = useState<string>('');
  const [obiPollError, setObiPollError] = useState<string | null>(null);
  const [superTenPollError, setSuperTenPollError] = useState<string | null>(null);

  // Local editable tuning sliders synced with current indicator
  const [lengthPeriod, setLengthPeriod] = useState<number>(indicator.params.lengthPeriod);
  const [deltaThreshold, setDeltaThreshold] = useState<number>(indicator.params.minVolumeMultiplier);
  const [smoothing, setSmoothing] = useState<number>(indicator.params.smoothing);
  const [voteWeight, setVoteWeight] = useState<number>(indicator.voteMultiplier);

  useEffect(() => {
    if (obiEngine) setLiveObi(obiEngine);
  }, [obiEngine]);

  useEffect(() => {
    if (superTen) setLiveSuperTen(superTen);
  }, [superTen]);

  // DOM/L2 orderbook imbalance is delegated to Bookmap
  const isObi = false;
  const isSuperTen = SUPER_TEN_IDS.includes(indicator.id);

  // Retired Python AccurateOBIEngine and SuperTenEngine endpoints removed (Classic Scanner only).
  useEffect(() => {
    setObiPollError(null);
    setSuperTenPollError(null);
  }, [symbol, isObi, isSuperTen]);

  useEffect(() => {
    setLengthPeriod(indicator.params.lengthPeriod);
    setDeltaThreshold(indicator.params.minVolumeMultiplier);
    setSmoothing(indicator.params.smoothing);
    setVoteWeight(indicator.voteMultiplier);
    setSaveToast(null);
  }, [indicator]);

  // Main & Sub-oscillator chart refs
  const mainContainerRef = useRef<HTMLDivElement | null>(null);
  const subContainerRef = useRef<HTMLDivElement | null>(null);
  const mainChartRef = useRef<IChartApi | null>(null);
  const subChartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const overlay1Ref = useRef<ISeriesApi<'Line'> | null>(null);
  const overlay2Ref = useRef<ISeriesApi<'Line'> | null>(null);
  const overlay3Ref = useRef<ISeriesApi<'Line'> | null>(null);
  const subOscRef = useRef<ISeriesApi<'Baseline'> | null>(null);
  const subSignalRef = useRef<ISeriesApi<'Line'> | null>(null);
  const markersPluginRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const priceLinesRef = useRef<Array<ReturnType<ISeriesApi<'Candlestick'>['createPriceLine']>>>([]);

  const telemetry = useMemo(
    () =>
      computeIndicatorTelemetryFromKlines(
        symbol,
        klines,
        quant65,
        isObi ? liveObi : null,
        isSuperTen ? liveSuperTen : null
      ),
    [symbol, klines, quant65, isObi, liveObi, isSuperTen, liveSuperTen]
  );

  // Draft config for live preview on quick backtest
  const draftIndicator = useMemo<IndicatorConfig>(
    () => ({
      ...indicator,
      voteMultiplier: voteWeight,
      params: {
        ...indicator.params,
        lengthPeriod,
        minVolumeMultiplier: deltaThreshold,
        smoothing
      }
    }),
    [indicator, voteWeight, lengthPeriod, deltaThreshold, smoothing]
  );

  const backtest = useMemo(() => {
    void backtestTrigger;
    return runQuickBacktest(draftIndicator, klines);
  }, [draftIndicator, klines, backtestTrigger]);

  // Price change across fetched window
  const priceChangePct = useMemo(() => {
    if (klines.length < 2) return 0;
    const first = klines[Math.max(0, klines.length - 96)].open;
    const last = klines[klines.length - 1].close;
    return first > 0 ? ((last - first) / first) * 100 : 0;
  }, [klines]);

  // Derive EP, TP1, TP2, SL either from active signal or live ATR
  const tradeLevels = useMemo(() => {
    if (activeSignalForSymbol && activeSignalForSymbol.symbol === symbol) {
      return {
        source: 'ACTIVE SIGNAL',
        direction: activeSignalForSymbol.direction,
        ep: activeSignalForSymbol.entryPrice,
        tp1: activeSignalForSymbol.targets[0]?.price || activeSignalForSymbol.entryPrice * 1.015,
        tp2: activeSignalForSymbol.targets[1]?.price || activeSignalForSymbol.entryPrice * 1.03,
        sl: activeSignalForSymbol.stopLossPrice
      };
    }
    if (!telemetry || telemetry.lastClose <= 0) return null;
    const p = telemetry.lastClose;
    const reading = telemetry.perIndicatorState[indicator.id];
    const isLong = reading?.bias !== 'BEARISH';
    const tp1Move = 0.055 / 5 + 0.001; // +5.5% Net ROI @ 5x + round-trip fee
    const slMove = 0.08 / 5 - 0.001; // -8.0% Net ROI @ 5x - round-trip fee
    return {
      source: 'LIVE 5X LEVELS',
      direction: isLong ? ('LONG' as const) : ('SHORT' as const),
      ep: p,
      tp1: isLong ? p * (1 + tp1Move) : Math.max(p * 0.1, p * (1 - tp1Move)),
      tp2: isLong ? p * (1 + tp1Move * 1.8) : Math.max(p * 0.1, p * (1 - tp1Move * 1.8)),
      sl: isLong ? Math.max(p * 0.2, p * (1 - slMove)) : p * (1 + slMove)
    };
  }, [activeSignalForSymbol, symbol, telemetry, indicator.id]);

  // Fetch historical candles & connect live Binance/Bybit WebSocket kline stream
  useEffect(() => {
    let isMounted = true;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attemptCount = 0;

    const loadHistory = async () => {
      setLoading(true);
      setChartError(null);
      try {
        const res = await fetch(
          `/api/binance/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(timeframe)}&limit=180`
        );
        if (!res.ok) throw new Error('API Connection Error');
        const raw = await res.json();
        if (!Array.isArray(raw) || raw.length === 0) throw new Error('API Connection Error');
        const parsed: KlineBar[] = raw.map((r: (string | number)[]) => ({
          openTime: Number(r[0]),
          open: parseFloat(String(r[1])),
          high: parseFloat(String(r[2])),
          low: parseFloat(String(r[3])),
          close: parseFloat(String(r[4])),
          volume: parseFloat(String(r[5])),
          takerBuyBaseVol: parseFloat(String(r[9] || 0))
        }));
        if (isMounted) {
          setKlines(parsed);
          setLoading(false);
        }
      } catch {
        if (isMounted) {
          setChartError('API Connection Error');
          setLoading(false);
        }
      }
    };

    const connectWs = () => {
      if (!isMounted) return;
      const mode = attemptCount % 3; // 0: Binance Futures, 1: Binance Spot, 2: Bybit Linear
      const useBybit = mode === 2;
      setWsStatus('connecting');

      if (!useBybit) {
        try {
          const isFutures = mode === 0;
          ws = new WebSocket(
            isFutures
              ? `wss://fstream.binance.com/ws/${symbol.toLowerCase()}@kline_${timeframe}`
              : `wss://stream.binance.com:9443/ws/${symbol.toLowerCase()}@kline_${timeframe}`
          );
          ws.onopen = () => {
            if (isMounted) setWsStatus(isFutures ? 'binance_futures' : 'binance');
          };
          ws.onmessage = (ev) => {
            if (!isMounted) return;
            try {
              const msg = JSON.parse(ev.data);
              const k = msg?.k;
              if (!k) return;
              const bar: KlineBar = {
                openTime: Number(k.t),
                open: parseFloat(k.o),
                high: parseFloat(k.h),
                low: parseFloat(k.l),
                close: parseFloat(k.c),
                volume: parseFloat(k.v),
                takerBuyBaseVol: parseFloat(k.V || 0)
              };
              setKlines((prev) => {
                if (prev.length === 0) return [bar];
                const last = prev[prev.length - 1];
                if (last.openTime === bar.openTime) {
                  const copy = prev.slice();
                  copy[copy.length - 1] = bar;
                  return copy;
                }
                return [...prev.slice(-179), bar];
              });
            } catch {
              // Ignore malformed kline packet
            }
          };
          ws.onerror = () => ws?.close();
          ws.onclose = () => {
            if (!isMounted) return;
            attemptCount++;
            setWsStatus('error');
            reconnectTimer = setTimeout(connectWs, 3000);
          };
        } catch {
          attemptCount++;
          reconnectTimer = setTimeout(connectWs, 3000);
        }
      } else {
        const bybitInterval =
          timeframe === '1m'
            ? '1'
            : timeframe === '5m'
            ? '5'
            : timeframe === '15m'
            ? '15'
            : timeframe === '1h'
            ? '60'
            : timeframe === '4h'
            ? '240'
            : 'D';
        try {
          ws = new WebSocket('wss://stream.bybit.com/v5/public/linear');
          ws.onopen = () => {
            if (!isMounted || !ws) return;
            ws.send(
              JSON.stringify({
                op: 'subscribe',
                args: [`kline.${bybitInterval}.${symbol}`]
              })
            );
            setWsStatus('bybit');
          };
          ws.onmessage = (ev) => {
            if (!isMounted) return;
            try {
              const msg = JSON.parse(ev.data);
              const row = Array.isArray(msg?.data) ? msg.data[0] : null;
              if (!row) return;
              const bar: KlineBar = {
                openTime: Number(row.start),
                open: parseFloat(row.open),
                high: parseFloat(row.high),
                low: parseFloat(row.low),
                close: parseFloat(row.close),
                volume: parseFloat(row.volume || 0),
                takerBuyBaseVol: 0
              };
              setKlines((prev) => {
                if (prev.length === 0) return [bar];
                const last = prev[prev.length - 1];
                if (last.openTime === bar.openTime) {
                  const copy = prev.slice();
                  copy[copy.length - 1] = bar;
                  return copy;
                }
                return [...prev.slice(-179), bar];
              });
            } catch {
              // Ignore parse failure
            }
          };
          ws.onerror = () => ws?.close();
          ws.onclose = () => {
            if (!isMounted) return;
            attemptCount++;
            setWsStatus('error');
            reconnectTimer = setTimeout(connectWs, 3500);
          };
        } catch {
          attemptCount++;
          reconnectTimer = setTimeout(connectWs, 3500);
        }
      }
    };

    void loadHistory();
    connectWs();

    return () => {
      isMounted = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) ws.close();
    };
  }, [symbol, timeframe]);

  // Initialize Dual-Pane Lightweight Charts (Main Candles + Bottom Oscillator Sub-pane)
  useEffect(() => {
    const mainEl = mainContainerRef.current;
    const subEl = subContainerRef.current;
    if (!mainEl || !subEl) return;

    const mainChart = createChart(mainEl, {
      width: mainEl.clientWidth || 360,
      height: 205,
      layout: {
        background: { type: ColorType.Solid, color: '#091017' },
        textColor: '#94A3B8',
        fontSize: 10
      },
      grid: {
        vertLines: { color: 'rgba(30, 41, 59, 0.35)' },
        horzLines: { color: 'rgba(30, 41, 59, 0.35)' }
      },
      rightPriceScale: {
        borderColor: 'rgba(51, 65, 85, 0.5)'
      },
      timeScale: {
        borderColor: 'rgba(51, 65, 85, 0.5)',
        visible: false
      }
    });

    const candleSeries = mainChart.addSeries(CandlestickSeries, {
      upColor: '#10B981',
      downColor: '#F43F5E',
      borderVisible: false,
      wickUpColor: '#10B981',
      wickDownColor: '#F43F5E'
    });

    const volumeSeries = mainChart.addSeries(HistogramSeries, {
      color: 'rgba(56, 189, 248, 0.25)',
      priceFormat: { type: 'volume' },
      priceScaleId: ''
    });
    volumeSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 }
    });

    const o1 = mainChart.addSeries(LineSeries, {
      color: '#10B981',
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: false
    });
    const o2 = mainChart.addSeries(LineSeries, {
      color: '#F43F5E',
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: false
    });
    const o3 = mainChart.addSeries(LineSeries, {
      color: '#38BDF8',
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      priceLineVisible: false,
      lastValueVisible: false
    });

    const subChart = createChart(subEl, {
      width: subEl.clientWidth || 360,
      height: 78,
      layout: {
        background: { type: ColorType.Solid, color: '#091017' },
        textColor: '#64748B',
        fontSize: 9
      },
      grid: {
        vertLines: { color: 'rgba(30, 41, 59, 0.3)' },
        horzLines: { color: 'rgba(30, 41, 59, 0.3)' }
      },
      rightPriceScale: {
        borderColor: 'rgba(51, 65, 85, 0.5)'
      },
      timeScale: {
        borderColor: 'rgba(51, 65, 85, 0.5)',
        timeVisible: true,
        secondsVisible: false
      }
    });

    const subOsc = subChart.addSeries(BaselineSeries, {
      baseValue: { type: 'price', price: 0 },
      topLineColor: '#10B981',
      topFillColor1: 'rgba(16, 185, 129, 0.32)',
      topFillColor2: 'rgba(16, 185, 129, 0.04)',
      bottomLineColor: '#F43F5E',
      bottomFillColor1: 'rgba(244, 63, 94, 0.04)',
      bottomFillColor2: 'rgba(244, 63, 94, 0.32)',
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: false
    });

    const subSignal = subChart.addSeries(LineSeries, {
      color: 'rgba(248, 250, 252, 0.45)',
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false
    });

    markersPluginRef.current = createSeriesMarkers(candleSeries, []);

    mainChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (range) subChart.timeScale().setVisibleLogicalRange(range);
    });
    subChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (range) mainChart.timeScale().setVisibleLogicalRange(range);
    });

    mainChartRef.current = mainChart;
    subChartRef.current = subChart;
    candleSeriesRef.current = candleSeries;
    volumeSeriesRef.current = volumeSeries;
    overlay1Ref.current = o1;
    overlay2Ref.current = o2;
    overlay3Ref.current = o3;
    subOscRef.current = subOsc;
    subSignalRef.current = subSignal;

    const handleResize = () => {
      if (mainContainerRef.current && mainChartRef.current) {
        mainChartRef.current.applyOptions({ width: mainContainerRef.current.clientWidth || 360 });
      }
      if (subContainerRef.current && subChartRef.current) {
        subChartRef.current.applyOptions({ width: subContainerRef.current.clientWidth || 360 });
      }
    };
    window.addEventListener('resize', handleResize);

    return () => {
      window.removeEventListener('resize', handleResize);
      mainChart.remove();
      subChart.remove();
      mainChartRef.current = null;
      subChartRef.current = null;
      candleSeriesRef.current = null;
      volumeSeriesRef.current = null;
      overlay1Ref.current = null;
      overlay2Ref.current = null;
      overlay3Ref.current = null;
      subOscRef.current = null;
      subSignalRef.current = null;
      markersPluginRef.current = null;
      priceLinesRef.current = [];
    };
  }, []);

  // Push klines + overlays + BUY/SELL markers + EP/TP1/TP2/SL lines + lower oscillator
  useEffect(() => {
    const candleSeries = candleSeriesRef.current;
    const volSeries = volumeSeriesRef.current;
    const o1 = overlay1Ref.current;
    const o2 = overlay2Ref.current;
    const o3 = overlay3Ref.current;
    const subOsc = subOscRef.current;
    const subSig = subSignalRef.current;
    if (!candleSeries || !volSeries || !o1 || !o2 || !o3 || !subOsc || !subSig || klines.length === 0) {
      return;
    }

    const candleData = klines.map((k) => ({
      time: Math.floor(k.openTime / 1000) as UTCTimestamp,
      open: k.open,
      high: k.high,
      low: k.low,
      close: k.close
    }));
    const volData = klines.map((k) => ({
      time: Math.floor(k.openTime / 1000) as UTCTimestamp,
      value: k.volume,
      color: k.close >= k.open ? 'rgba(16, 185, 129, 0.35)' : 'rgba(244, 63, 94, 0.35)'
    }));

    candleSeries.setData(candleData);
    volSeries.setData(volData);

    const closes = klines.map((k) => k.close);
    const times = candleData.map((d) => d.time);

    // Main overlays based on indicator & live tuning sliders
    if (
      indicator.id === 'tr_supertrend' ||
      indicator.id === 'short_supertrend_bear' ||
      indicator.id === 'tr_chandelier_exit'
    ) {
      const st = calcSupertrendSeries(klines, Math.max(5, lengthPeriod), Math.max(1.5, deltaThreshold));
      const emaBase = calcEmaSeries(closes, Math.max(12, lengthPeriod * 2));
      o1.setData(times.map((t, i) => ({ time: t, value: st[i].line })));
      o2.setData(times.map((t, i) => ({ time: t, value: emaBase[i] })));
      o3.setData([]);
    } else if (
      indicator.id === 'osc_ttm_squeeze' ||
      indicator.id === 'vol_keltner' ||
      indicator.id === 'vol_donchian' ||
      indicator.id === 'vol_mean_rev_z' ||
      indicator.id === 'short_atr_cushion' ||
      indicator.id === 'vol_atr_pct'
    ) {
      const winLen = Math.max(10, lengthPeriod);
      const upper: Array<{ time: UTCTimestamp; value: number }> = [];
      const lower: Array<{ time: UTCTimestamp; value: number }> = [];
      const mid: Array<{ time: UTCTimestamp; value: number }> = [];
      for (let i = winLen - 1; i < closes.length; i++) {
        const win = closes.slice(i - (winLen - 1), i + 1);
        const avg = win.reduce((a, b) => a + b, 0) / winLen;
        const std = Math.sqrt(win.reduce((a, b) => a + (b - avg) ** 2, 0) / winLen);
        upper.push({ time: times[i], value: avg + 2 * std });
        lower.push({ time: times[i], value: avg - 2 * std });
        mid.push({ time: times[i], value: avg });
      }
      o1.setData(upper);
      o2.setData(lower);
      o3.setData(mid);
    } else {
      const fast = calcEmaSeries(closes, Math.max(4, Math.round(lengthPeriod * 0.65)));
      const slow = calcEmaSeries(closes, Math.max(9, lengthPeriod));
      const anchor = calcEmaSeries(closes, Math.min(200, Math.max(30, lengthPeriod * 3)));
      o1.setData(times.map((t, i) => ({ time: t, value: fast[i] })));
      o2.setData(times.map((t, i) => ({ time: t, value: slow[i] })));
      o3.setData(times.map((t, i) => ({ time: t, value: anchor[i] })));
    }

    // Lower oscillator pane (Orderflow Momentum / RSI Centered / MACD 12,26,9)
    if (
      indicator.id === 'osc_rsi_14' ||
      indicator.id === 'short_rsi_zone' ||
      indicator.id === 'osc_stoch_rsi' ||
      indicator.id === 'osc_mfi_14' ||
      indicator.id === 'osc_cci_20' ||
      indicator.id === 'tr_adx' ||
      indicator.id === 'short_adx_bear_impulse' ||
      indicator.id === 'long_adx_exhaustion_guard'
    ) {
      const oscPts = klines.map((_, i) => {
        const val = calcRsiAt(closes.slice(0, i + 1), Math.max(6, lengthPeriod)) ?? 50;
        return { time: times[i], value: val - 50 };
      });
      const sigSeries = calcEmaSeries(
        oscPts.map((p) => p.value),
        Math.max(2, smoothing)
      );
      subOsc.setData(oscPts);
      subSig.setData(times.map((t, i) => ({ time: t, value: sigSeries[i] })));
    } else if (
      indicator.id === 'osc_macd' ||
      indicator.id === 'osc_macd_bear' ||
      indicator.id === 'osc_roc_12'
    ) {
      const fastLen = Math.max(4, lengthPeriod);
      const slowLen = Math.max(fastLen + 6, 26);
      const sigLen = Math.max(3, smoothing);
      const line = calcEmaSeries(closes, fastLen).map((v, i) => v - calcEmaSeries(closes, slowLen)[i]);
      const sig = calcEmaSeries(line, sigLen);
      const hist = line.map((v, i) => v - sig[i]);
      subOsc.setData(times.map((t, i) => ({ time: t, value: hist[i] })));
      subSig.setData(times.map((t, i) => ({ time: t, value: sig[i] })));
    } else {
      const rawDelta = klines.map((k) => {
        const buy = k.takerBuyBaseVol > 0 ? k.takerBuyBaseVol : k.close >= k.open ? k.volume * 0.56 : k.volume * 0.44;
        const sell = Math.max(0, k.volume - buy);
        return k.volume > 0 ? ((buy - sell) / k.volume) * 100 : 0;
      });
      const smoothOsc = calcEmaSeries(rawDelta, Math.max(2, smoothing));
      const smoothSig = calcEmaSeries(smoothOsc, Math.max(3, smoothing + 4));
      subOsc.setData(times.map((t, i) => ({ time: t, value: smoothOsc[i] })));
      subSig.setData(times.map((t, i) => ({ time: t, value: smoothSig[i] })));
    }

    // BUY / SELL markers from real 100-candle walk-forward signals
    if (markersPluginRef.current) {
      const seriesMarkers = backtest.markers.slice(-6).map((m) => ({
        time: m.timeSec as UTCTimestamp,
        position: (m.type === 'BUY' ? 'belowBar' : 'aboveBar') as 'belowBar' | 'aboveBar',
        color: m.type === 'BUY' ? '#10B981' : '#F43F5E',
        shape: (m.type === 'BUY' ? 'arrowUp' : 'arrowDown') as 'arrowUp' | 'arrowDown',
        text: `${m.type} ($${formatDynamicPrice(m.price)})`
      }));
      markersPluginRef.current.setMarkers(seriesMarkers);
    }

    // Horizontal EP, TP1, TP2, SL lines
    priceLinesRef.current.forEach((pl) => {
      try {
        candleSeries.removePriceLine(pl);
      } catch {
        // Ignore stale price line
      }
    });
    priceLinesRef.current = [];

    if (tradeLevels) {
      priceLinesRef.current.push(
        candleSeries.createPriceLine({
          price: tradeLevels.ep,
          color: '#38BDF8',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: 'EP'
        }),
        candleSeries.createPriceLine({
          price: tradeLevels.tp1,
          color: '#10B981',
          lineWidth: 1,
          lineStyle: LineStyle.Solid,
          axisLabelVisible: true,
          title: 'TP (+5.5%)'
        }),
        candleSeries.createPriceLine({
          price: tradeLevels.sl,
          color: '#F43F5E',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: 'SL (-8.0%)'
        })
      );
    }
  }, [klines, indicator.id, lengthPeriod, deltaThreshold, smoothing, backtest.markers, tradeLevels]);

  const currentIdx = allIndicators.findIndex((i) => i.id === indicator.id);
  const handlePrev = () => {
    const prevIdx = (currentIdx - 1 + allIndicators.length) % allIndicators.length;
    onSelectIndicator(allIndicators[prevIdx].id);
  };
  const handleNext = () => {
    const nextIdx = (currentIdx + 1) % allIndicators.length;
    onSelectIndicator(allIndicators[nextIdx].id);
  };

  const activeReading = telemetry?.perIndicatorState[indicator.id];
  const winRate = isObi
    ? performance?.allTimeWinRatePct ?? liveObi?.win_rate ?? 0
    : performance?.allTimeWinRatePct ?? 0;
  const ringCircumference = 2 * Math.PI * 14;
  const ringOffset = ringCircumference * (1 - Math.min(100, Math.max(0, winRate)) / 100);
  const cardPostMortems = postMortems.filter((pm) => pm.indicatorId === indicator.id);
  const indicatorLogs = autoTuneLogs.filter((l) => l.indicatorId === indicator.id);

  const handleSave = () => {
    onSaveTuning(indicator.id, {
      lengthPeriod,
      minVolumeMultiplier: deltaThreshold,
      smoothing,
      voteMultiplier: voteWeight
    });
    setSaveToast('Parameters & Vote Weight saved to terminal and synced.');
    setTimeout(() => setSaveToast(null), 3200);
  };

  const handleReset = () => {
    const def = DEFAULT_INDICATORS.find((d) => d.id === indicator.id) || indicator;
    setLengthPeriod(def.params.lengthPeriod);
    setDeltaThreshold(def.params.minVolumeMultiplier);
    setSmoothing(def.params.smoothing);
    setVoteWeight(def.voteMultiplier);
    onSaveTuning(indicator.id, {
      lengthPeriod: def.params.lengthPeriod,
      minVolumeMultiplier: def.params.minVolumeMultiplier,
      smoothing: def.params.smoothing,
      voteMultiplier: def.voteMultiplier
    });
    setSaveToast('Restored factory parameter defaults.');
    setTimeout(() => setSaveToast(null), 2800);
  };

  return (
    <div className="min-h-screen bg-[#080E14] text-white pb-24 px-3.5 pt-4 max-w-md mx-auto">
      {/* Top Navigation Row: Back + Prev/Next */}
      <div className="flex items-center justify-between gap-2 mb-3">
        <button
          type="button"
          onClick={onClose}
          className="flex items-center gap-1.5 text-xs font-bold text-emerald-400 hover:text-emerald-300 py-1.5 pr-2 cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Indicators</span>
        </button>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handlePrev}
            className="px-2.5 py-1 rounded-lg bg-[#0F1821] border border-slate-800 hover:border-slate-700 text-[11px] font-semibold text-slate-300 flex items-center gap-0.5 cursor-pointer"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span>Prev</span>
          </button>
          <button
            type="button"
            onClick={handleNext}
            className="px-2.5 py-1 rounded-lg bg-[#0F1821] border border-slate-800 hover:border-slate-700 text-[11px] font-semibold text-slate-300 flex items-center gap-0.5 cursor-pointer"
          >
            <span>Next</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Indicator Title & ON/OFF Pill Switch */}
      <div className="flex items-start justify-between gap-3 mb-2">
        <div className="min-w-0">
          <h2 className="text-lg font-extrabold text-white tracking-tight truncate">
            {indicator.title}
          </h2>
          <p className="text-[11px] text-slate-400 truncate">{indicator.subtitle}</p>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={indicator.enabled}
          onClick={() => onToggleEnabled(indicator.id)}
          className={`flex items-center gap-1.5 pl-2.5 pr-1 py-1 rounded-full transition-colors cursor-pointer shrink-0 ${
            indicator.enabled ? 'bg-emerald-500 text-slate-950' : 'bg-slate-700 text-slate-200'
          }`}
        >
          <span className="text-[10px] font-black tracking-wide">
            {indicator.enabled ? 'ON' : 'OFF'}
          </span>
          <span className="w-5 h-5 rounded-full bg-white shadow-sm block" />
        </button>
      </div>

      {/* Pair, Exchange, Live Price & Timeframe Row */}
      <div className="mb-2.5">
        <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums mb-1.5">
          <div className="flex items-center gap-1.5 min-w-0 truncate">
            <select
              value={symbol}
              onChange={(e) => setSymbol(e.target.value)}
              className="bg-[#0F1821] border border-slate-800 rounded-md px-1.5 py-0.5 text-[11px] font-bold text-slate-200 outline-none cursor-pointer"
              aria-label="Select Chart Pair"
            >
              {CHART_SYMBOLS.map((sym) => (
                <option key={sym} value={sym}>
                  {sym.replace('USDT', '/USDT')}
                </option>
              ))}
            </select>
            <span className="text-slate-500">·</span>
            <span className="text-slate-400 truncate">
              {wsStatus === 'bybit' ? 'Bybit Perp' : wsStatus === 'binance' ? 'Binance Spot' : 'Binance Perp'}
            </span>
          </div>

          <div
            className={`font-bold shrink-0 ${
              priceChangePct >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {telemetry?.lastClose ? `$${formatDynamicPrice(telemetry.lastClose)}` : '--'} (
            {priceChangePct >= 0 ? '+' : ''}
            {priceChangePct.toFixed(2)}%)
          </div>
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1 bg-[#0D151E] p-1 rounded-xl border border-slate-800/80">
            {CHART_TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => setTimeframe(tf)}
                className={`px-2 py-1 rounded-lg text-[10px] font-bold uppercase cursor-pointer transition-colors ${
                  timeframe === tf
                    ? 'bg-slate-700/80 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>

          <span
            className={`flex items-center gap-1 text-[10px] font-bold ${
              wsStatus === 'binance' || wsStatus === 'binance_futures' || wsStatus === 'bybit'
                ? 'text-emerald-400'
                : wsStatus === 'error'
                ? 'text-rose-400'
                : 'text-amber-300'
            }`}
          >
            <Radio className="w-3 h-3" />
            {wsStatus === 'binance_futures'
              ? 'FUTURES WS'
              : wsStatus === 'binance'
              ? 'WS LIVE'
              : wsStatus === 'bybit'
              ? 'BYBIT WS'
              : wsStatus === 'error'
              ? 'RECONNECT'
              : 'CONNECT'}
          </span>
        </div>
      </div>

      {/* Dual-Pane Live TradingView Chart */}
      <div className="rounded-2xl border border-slate-800/90 bg-[#091017] overflow-hidden mb-3 relative">
        <div ref={mainContainerRef} className="w-full h-[205px]" />
        <div className="border-t border-slate-800/80" />
        <div ref={subContainerRef} className="w-full h-[78px]" />

        {loading && (
          <div className="absolute inset-0 bg-[#091017]/85 flex items-center justify-center text-xs text-slate-300 gap-2">
            <RefreshCw className="w-4 h-4 animate-spin text-emerald-400" />
            <span>
              Loading {symbol} {timeframe} klines...
            </span>
          </div>
        )}
        {chartError && !loading && (
          <div className="absolute inset-0 bg-[#091017]/92 flex flex-col items-center justify-center text-xs text-rose-400 gap-1">
            <ShieldAlert className="w-5 h-5" />
            <span className="font-bold">{chartError}</span>
          </div>
        )}
      </div>

      {/* 3 Summary Stat Cards: LIVE SIGNAL / WIN RATE / VOTE WEIGHT */}
      <div className="grid grid-cols-3 gap-2 mb-3">
        <div
          className={`rounded-xl border p-2.5 flex flex-col justify-between ${
            activeReading?.bias === 'BULLISH'
              ? 'bg-emerald-950/35 border-emerald-500/50'
              : activeReading?.bias === 'BEARISH'
              ? 'bg-rose-950/35 border-rose-500/50'
              : 'bg-[#0F1821] border-slate-800'
          }`}
        >
          <span className="text-[9px] font-bold text-slate-400 tracking-wider uppercase">
            Live Signal:
          </span>
          <span
            className={`text-xs font-black mt-1 ${
              activeReading?.bias === 'BULLISH'
                ? 'text-emerald-400'
                : activeReading?.bias === 'BEARISH'
                ? 'text-rose-400'
                : 'text-slate-300'
            }`}
          >
            {activeReading?.bias === 'BULLISH'
              ? 'BULLISH ↑'
              : activeReading?.bias === 'BEARISH'
              ? 'BEARISH ↓'
              : 'NEUTRAL'}
          </span>
          {isObi && (
            <span className="text-[9px] font-mono text-slate-400 tabular-nums mt-0.5">
              Conf {liveObi?.confidence ?? activeReading?.confidencePct ?? 0}%
            </span>
          )}
        </div>

        <div className="rounded-xl border border-emerald-500/45 bg-[#0F1821] p-2.5 flex items-center justify-between gap-1.5">
          <div>
            <div className="text-[9px] font-bold text-slate-400 tracking-wider uppercase">
              {isObi ? 'Conf / W/R:' : 'Win Rate:'}
            </div>
            <div className="text-sm font-black font-mono text-white tabular-nums mt-0.5">
              {isObi && performance?.allTimeWinRatePct === null && liveObi?.win_rate === null
                ? `${liveObi?.confidence ?? 0}%`
                : `${winRate.toFixed(1)}%`}
            </div>
          </div>
          <svg className="w-8 h-8 -rotate-90 shrink-0" viewBox="0 0 36 36">
            <circle
              cx="18"
              cy="18"
              r="14"
              fill="none"
              stroke="rgba(51,65,85,0.6)"
              strokeWidth="3.5"
            />
            <circle
              cx="18"
              cy="18"
              r="14"
              fill="none"
              stroke="#10B981"
              strokeWidth="3.5"
              strokeLinecap="round"
              strokeDasharray={ringCircumference}
              strokeDashoffset={
                isObi && performance?.allTimeWinRatePct === null && liveObi?.win_rate === null
                  ? ringCircumference * (1 - Math.min(100, Math.max(0, liveObi?.confidence ?? 0)) / 100)
                  : ringOffset
              }
            />
          </svg>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0F1821] p-2.5 flex flex-col justify-between">
          <span className="text-[9px] font-bold text-slate-400 tracking-wider uppercase">
            {isObi ? 'DynWt:' : 'Vote Weight:'}
          </span>
          <span className="text-sm font-black font-mono text-white tabular-nums mt-0.5">
            {isObi ? `${(liveObi?.dyn_weight ?? 1.0).toFixed(2)}x` : `${voteWeight}x`}
          </span>
        </div>
      </div>

      {/* 3-Tab Segmented Switcher */}
      <div className="grid grid-cols-3 gap-1 bg-[#0F1821] p-1 rounded-xl border border-slate-800/90 mb-3">
        <button
          type="button"
          onClick={() => setActiveTab('logic')}
          className={`py-2 px-1 rounded-lg text-[10px] font-bold cursor-pointer transition-colors whitespace-nowrap truncate ${
            activeTab === 'logic'
              ? 'bg-slate-700/80 text-white'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          Logic &amp; Live Signal
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('tune')}
          className={`py-2 px-1 rounded-lg text-[10px] font-bold cursor-pointer transition-colors whitespace-nowrap truncate ${
            activeTab === 'tune'
              ? 'bg-slate-700/80 text-white'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          Tune &amp; Weight
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('history')}
          className={`py-2 px-1 rounded-lg text-[10px] font-bold cursor-pointer transition-colors whitespace-nowrap truncate ${
            activeTab === 'history'
              ? 'bg-slate-700/80 text-white'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          Backtest &amp; History
        </button>
      </div>

      {/* TAB 1: TUNE & WEIGHT (Matches Reference Right Screen) */}
      {activeTab === 'tune' && (
        <div className="bg-[#0F1821] border border-slate-800/90 rounded-2xl p-3.5 mb-3">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-xs font-extrabold text-white flex items-center gap-1.5">
              <Sliders className="w-3.5 h-3.5 text-emerald-400" />
              Parameter Tuning
            </h3>
            {indicator.autoTunedStatus === 'TIGHTENED' && (
              <span className="text-[9px] font-bold px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-amber-300">
                AI Auto-Tightened
              </span>
            )}
          </div>

          <div className="space-y-3.5 mb-4">
            {/* Length / Period */}
            <div>
              <div className="flex items-center justify-between text-[11px] mb-1">
                <span className="text-slate-300 font-medium">Length / Period</span>
                <span className="bg-[#091017] border border-slate-700/80 rounded-md px-2.5 py-0.5 font-mono font-bold text-white tabular-nums">
                  {lengthPeriod}
                </span>
              </div>
              <input
                type="range"
                min={5}
                max={50}
                step={1}
                value={lengthPeriod}
                onChange={(e) => setLengthPeriod(Number(e.target.value))}
                className="w-full accent-emerald-400 cursor-pointer h-1.5 bg-slate-800 rounded-lg"
              />
            </div>

            {/* Delta / Volume Threshold */}
            <div>
              <div className="flex items-center justify-between text-[11px] mb-1">
                <span className="text-slate-300 font-medium">
                  Delta / Vol Threshold {isObi ? '(Z-Score eq.)' : ''}
                </span>
                <span className="bg-[#091017] border border-slate-700/80 rounded-md px-2.5 py-0.5 font-mono font-bold text-white tabular-nums">
                  {deltaThreshold.toFixed(1)}x
                </span>
              </div>
              <input
                type="range"
                min={1.0}
                max={3.5}
                step={0.1}
                value={deltaThreshold}
                onChange={(e) => setDeltaThreshold(Number(e.target.value))}
                className="w-full accent-emerald-400 cursor-pointer h-1.5 bg-slate-800 rounded-lg"
              />
            </div>

            {/* Smoothing */}
            <div>
              <div className="flex items-center justify-between text-[11px] mb-1">
                <span className="text-slate-300 font-medium">
                  Smoothing {isObi ? '(EMA Period)' : ''}
                </span>
                <span className="bg-[#091017] border border-slate-700/80 rounded-md px-2.5 py-0.5 font-mono font-bold text-white tabular-nums">
                  {smoothing}
                </span>
              </div>
              <input
                type="range"
                min={2}
                max={15}
                step={1}
                value={smoothing}
                onChange={(e) => setSmoothing(Number(e.target.value))}
                className="w-full accent-emerald-400 cursor-pointer h-1.5 bg-slate-800 rounded-lg"
              />
            </div>
          </div>

          {/* Vote Influence Weight */}
          <div className="pt-3 border-t border-slate-800/80 mb-4">
            <div className="flex items-center justify-between mb-2">
              <div className="text-xs font-extrabold text-white">Vote Influence Weight</div>
              {isObi && (
                <span className="text-[10px] font-mono text-cyan-300">
                  dyn_weight: {(liveObi?.dyn_weight ?? 1.0).toFixed(2)}x
                </span>
              )}
            </div>
            <input
              type="range"
              min={1}
              max={5}
              step={1}
              value={voteWeight}
              onChange={(e) => setVoteWeight(Number(e.target.value))}
              className="w-full accent-emerald-400 cursor-pointer h-1.5 bg-slate-800 rounded-lg"
            />
            <div className="flex items-center justify-between text-[10px] font-mono text-slate-400 mt-1.5">
              {[1, 2, 3, 4, 5].map((step) => (
                <button
                  key={step}
                  type="button"
                  onClick={() => setVoteWeight(step)}
                  className={`cursor-pointer ${
                    voteWeight === step ? 'text-emerald-400 font-extrabold' : 'hover:text-white'
                  }`}
                >
                  {step}x
                </button>
              ))}
            </div>
          </div>

          {/* Save & Apply + Reset */}
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={handleSave}
              className="py-2.5 px-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs cursor-pointer transition-colors shadow-lg shadow-emerald-500/20"
            >
              Save &amp; Apply
            </button>
            <button
              type="button"
              onClick={handleReset}
              className="py-2.5 px-3 rounded-xl bg-[#091017] hover:bg-slate-800 border border-slate-700 text-slate-200 font-bold text-xs cursor-pointer transition-colors"
            >
              Reset
            </button>
          </div>

          {saveToast && (
            <div className="mt-2.5 px-3 py-2 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-[10px] text-emerald-300 flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>{saveToast}</span>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: LOGIC & LIVE SIGNAL */}
      {activeTab === 'logic' && (
        <div className="space-y-3 mb-3">
          {/* Active Formula Telemetry */}
          <div className="bg-[#0F1821] border border-slate-800/90 rounded-2xl p-3.5">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-extrabold text-white flex items-center gap-1.5">
                <TrendingUp className="w-3.5 h-3.5 text-emerald-400" />
                Live Overlay Telemetry ({symbol.replace('USDT', '')} {timeframe})
              </span>
              <span className="text-[10px] font-mono text-cyan-300">
                {activeReading?.strengthScore ?? '--'}% Strength
              </span>
            </div>
            <div className="text-[11px] font-mono text-emerald-300 bg-[#091017] border border-slate-800 rounded-xl p-2.5 mb-2.5">
              {activeReading?.readingLabel || 'Computing indicator levels...'}
            </div>
            <p className="text-[11px] text-slate-400 leading-relaxed mb-2.5">
              {indicator.description}
            </p>
            <div className="flex items-center justify-between text-[10px] font-mono text-slate-300 pt-2 border-t border-slate-800/80">
              <span>Regime: {telemetry?.regime || '--'}</span>
              <span className={btcGuardActive ? 'text-rose-400 font-bold' : 'text-emerald-400'}>
                BTC 5m: {btc5mMovePct >= 0 ? '+' : ''}
                {btc5mMovePct.toFixed(2)}% ({btcGuardActive ? 'HOLD' : 'CLEAR'})
              </span>
            </div>
          </div>

          {/* Retired Python AccurateOBIEngine panel removed (Classic Scanner only) */}

          {/* Retired Python SuperTenEngine panel removed (Classic Scanner only) */}

          {/* EP / TP (+5.5% Net) / SL (-8.0% Net) Levels */}
          {tradeLevels && (
            <div className="bg-[#0F1821] border border-slate-800/90 rounded-2xl p-3.5">
              <div className="flex items-center justify-between text-[10px] text-slate-400 mb-2">
                <span className="font-bold uppercase tracking-wider">
                  Plotted Levels ({tradeLevels.source})
                </span>
                <span
                  className={`font-extrabold ${
                    tradeLevels.direction === 'LONG' ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {tradeLevels.direction}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1.5 text-center font-mono tabular-nums">
                <div className="bg-[#091017] border border-sky-500/30 rounded-xl p-2">
                  <div className="text-[9px] text-sky-400 font-bold">EP</div>
                  <div className="text-[11px] font-bold text-white mt-0.5 truncate">
                    ${formatDynamicPrice(tradeLevels.ep)}
                  </div>
                </div>
                <div className="bg-[#091017] border border-emerald-500/30 rounded-xl p-2">
                  <div className="text-[9px] text-emerald-400 font-bold">TP (+5.5%)</div>
                  <div className="text-[11px] font-bold text-emerald-300 mt-0.5 truncate">
                    ${formatDynamicPrice(tradeLevels.tp1)}
                  </div>
                </div>
                <div className="bg-[#091017] border border-rose-500/30 rounded-xl p-2">
                  <div className="text-[9px] text-rose-400 font-bold">SL (-8.0%)</div>
                  <div className="text-[11px] font-bold text-rose-300 mt-0.5 truncate">
                    ${formatDynamicPrice(tradeLevels.sl)}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Today Performance Bar */}
          {performance && (
            <div className="bg-[#0F1821] border border-slate-800/90 rounded-2xl p-3.5">
              <div className="flex items-center justify-between text-[10px] mb-2">
                <span className="font-bold text-slate-300 uppercase">Today&apos;s Tracking</span>
                <span className="font-mono font-bold text-emerald-400 tabular-nums">
                  {performance.todayWinRatePct !== null
                    ? `${performance.todayWinRatePct.toFixed(1)}% Today W/R`
                    : '0 Closed Today'}
                </span>
              </div>
              <div className="grid grid-cols-5 gap-1.5 text-center font-mono tabular-nums text-[10px]">
                <div className="bg-[#091017] rounded-lg py-1.5">
                  <div className="text-[8px] text-slate-400">Signals</div>
                  <div className="font-bold text-white">{performance.todayTotalSignals}</div>
                </div>
                <div className="bg-[#091017] rounded-lg py-1.5">
                  <div className="text-[8px] text-sky-400">EP Hit</div>
                  <div className="font-bold text-sky-300">{performance.todayEpHit}</div>
                </div>
                <div className="bg-[#091017] rounded-lg py-1.5">
                  <div className="text-[8px] text-emerald-400">TP1 Hit</div>
                  <div className="font-bold text-emerald-300">{performance.todayTp1Hit}</div>
                </div>
                <div className="bg-[#091017] rounded-lg py-1.5">
                  <div className="text-[8px] text-rose-400">SL Hit</div>
                  <div className="font-bold text-rose-300">{performance.todaySlHit}</div>
                </div>
                <div className="bg-[#091017] rounded-lg py-1.5">
                  <div className="text-[8px] text-amber-400">Running</div>
                  <div className="font-bold text-amber-300">{performance.todayActiveRunning}</div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: BACKTEST & HISTORY (Failed Signals Post-Mortem + AI Auto-Tuning) */}
      {activeTab === 'history' && (
        <div className="space-y-3 mb-3">
          {/* Cumulative Historical Performance */}
          {performance && (
            <div className="bg-[#0F1821] border border-slate-800/90 rounded-2xl p-3 flex items-center justify-between text-xs font-mono tabular-nums">
              <div>
                <div className="text-[10px] text-slate-400">All-Time Cumulative W/R</div>
                <div className="text-base font-black text-emerald-400">
                  {performance.allTimeWinRatePct !== null
                    ? `${performance.allTimeWinRatePct.toFixed(1)}%`
                    : 'DATA_UNAVAILABLE'}
                </div>
              </div>
              <div className="text-right text-[11px] text-slate-300">
                <div>
                  {performance.allTimeWins} Wins / {performance.allTimeLosses} Losses
                </div>
                <div className="text-[10px] text-slate-400">
                  {performance.allTimeTotalTrades} Total Closed
                </div>
              </div>
            </div>
          )}

          {/* Failed Signals & Root Cause Analysis */}
          <div className="bg-[#0F1821] border border-slate-800/90 rounded-2xl p-3.5">
            <div className="flex items-center gap-1.5 text-xs font-extrabold text-white mb-2.5">
              <AlertTriangle className="w-4 h-4 text-rose-400" />
              <span>Failed Signals &amp; Root Cause Analysis ({cardPostMortems.length})</span>
            </div>
            {cardPostMortems.length === 0 ? (
              <div className="text-[11px] text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 rounded-xl p-2.5">
                Zero SL hits logged for {indicator.shortName} in active history.
              </div>
            ) : (
              <div className="space-y-2">
                {cardPostMortems.slice(0, 5).map((pm) => (
                  <div
                    key={pm.id}
                    className="bg-[#091017] border border-rose-500/25 rounded-xl p-2.5 text-[10px]"
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-extrabold text-white">
                        {pm.pair} · {pm.timeframe} ·{' '}
                        <span className={pm.direction === 'LONG' ? 'text-emerald-400' : 'text-rose-400'}>
                          {pm.direction}
                        </span>
                      </span>
                      <span className="font-mono font-bold text-rose-400 tabular-nums">
                        -{pm.slRoiPct.toFixed(1)}% SL
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-slate-400 font-mono tabular-nums mb-1">
                      <span>EP ${formatDynamicPrice(pm.entryPrice)}</span>
                      <span>SL ${formatDynamicPrice(pm.stopLossPrice)}</span>
                    </div>
                    <div className="text-[9px] font-bold text-rose-300 mb-0.5">
                      Root Cause: {pm.rootCauseTag}
                    </div>
                    <p className="text-slate-400 leading-snug">{pm.diagnosticNote}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Self-Correcting AI Adjustments Log */}
          {indicatorLogs.length > 0 && (
            <div className="bg-[#0F1821] border border-slate-800/90 rounded-2xl p-3.5">
              <div className="flex items-center gap-1.5 text-xs font-extrabold text-white mb-2">
                <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                <span>Auto-Tuning Adjustments</span>
              </div>
              <div className="space-y-2">
                {indicatorLogs.slice(0, 3).map((l) => (
                  <div key={l.id} className="bg-[#091017] border border-slate-800 rounded-xl p-2.5 text-[10px]">
                    <div className="font-bold text-indigo-300">{l.triggerReason}</div>
                    <div className="font-mono text-slate-300 mt-0.5">
                      {l.parameterChanged}: {l.previousValue} → {l.newValue} (Weight {l.weightBefore}%→{l.weightAfter}%)
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Bottom Quick 100-Candle Backtest Card (Matches Reference Bottom Section) */}
      <div className="bg-[#0F1821] border border-slate-800 rounded-2xl p-3">
        <button
          type="button"
          onClick={() => setBacktestTrigger((n) => n + 1)}
          className="w-full py-2 rounded-xl bg-[#091017] hover:bg-slate-800/80 border border-slate-700/80 text-xs font-extrabold text-white cursor-pointer transition-colors mb-2"
        >
          Quick {backtest.candleCount}-Candle Backtest
        </button>
        {backtest.dataUnavailable ? (
          <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl px-3 py-2 text-[10px] text-amber-200 leading-relaxed">
            <div className="font-bold text-amber-300 mb-0.5">
              L2 Depth History Unavailable (No Silent 0.0% W/R)
            </div>
            <div>{backtest.explanation}</div>
          </div>
        ) : (
          <div className="flex items-center justify-center gap-2 text-[10px] font-mono tabular-nums text-slate-400">
            <span>
              Win Rate:{' '}
              <strong className="text-emerald-400">{backtest.winRatePct.toFixed(1)}%</strong>
            </span>
            <span className="text-slate-600">|</span>
            <span>
              Net PnL:{' '}
              <strong className={backtest.netPnlPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                {backtest.netPnlPct >= 0 ? '+' : ''}
                {backtest.netPnlPct.toFixed(1)}%
              </strong>
            </span>
            <span className="text-slate-600">|</span>
            <span>
              Max Drawdown:{' '}
              <strong className="text-rose-400">-{backtest.maxDrawdownPct.toFixed(1)}%</strong>
            </span>
          </div>
        )}
      </div>
    </div>
  );
};
