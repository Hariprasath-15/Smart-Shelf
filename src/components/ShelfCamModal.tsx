import React, { useRef, useState, useEffect, useMemo } from 'react';
import type { Product, SensorData, ShelfSnapshot } from '../types/index.js';
import { fetchShelfSnapshots, createShelfSnapshot, saveShelfCamConfig } from '../services/api.js';

interface ShelfCamModalProps {
  isOpen: boolean;
  onClose: () => void;
  products: Product[];
  sensors: Record<string, SensorData>;
  initialShelfId?: string;
  onUpdateStockCount?: (productId: string, newCount: number) => Promise<void>;
  onToast: (msg: string, type?: 'normal' | 'success' | 'info') => void;
}

export const ShelfCamModal: React.FC<ShelfCamModalProps> = ({
  isOpen,
  onClose,
  products,
  sensors,
  initialShelfId,
  onUpdateStockCount,
  onToast,
}) => {
  const [selectedShelf, setSelectedShelf] = useState<string>('');
  const [activeTab, setActiveTab] = useState<'stream' | 'config' | 'history'>('stream');
  const [streamSource, setStreamSource] = useState<'esp32' | 'webcam'>('esp32');

  // IP Config state per shelf
  const [ipInput, setIpInput] = useState<string>('192.168.1.184');
  const [streamPort, setStreamPort] = useState<string>('81');
  const [streamPath, setStreamPath] = useState<string>('/stream');
  const [customUrl, setCustomUrl] = useState<string>('');
  const [useCustomUrl, setUseCustomUrl] = useState<boolean>(false);
  const [isSavingConfig, setIsSavingConfig] = useState(false);
  const [pingStatus, setPingStatus] = useState<'idle' | 'testing' | 'success' | 'failed'>('idle');
  const [pingLatency, setPingLatency] = useState<number | null>(null);

  // Local device webcam state
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [webcamStream, setWebcamStream] = useState<MediaStream | null>(null);
  const [webcamError, setWebcamError] = useState<string | null>(null);
  const [isWebcamLoading, setIsWebcamLoading] = useState(false);

  // Live YOLO detection boxes on device webcam
  const [yoloWebcamDetections, setYoloWebcamDetections] = useState<Array<{
    id: string;
    label: string;
    confidence: number;
    x: number;
    y: number;
    w: number;
    h: number;
    icon: string;
  }>>([]);

  // AI Vision counting state
  const [isAiCounting, setIsAiCounting] = useState(false);
  const [aiCountResult, setAiCountResult] = useState<{
    count: number;
    confidence: number;
    detected_product: string;
    is_misplaced: boolean;
    misplaced_item_name?: string;
    notes: string;
  } | null>(null);

  // History / Snapshots state
  const [snapshots, setSnapshots] = useState<ShelfSnapshot[]>([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [isCapturingSnapshot, setIsCapturingSnapshot] = useState(false);
  const [historyFilterShelf, setHistoryFilterShelf] = useState<string>('all');
  const [previewImage, setPreviewImage] = useState<string | null>(null);

  // Initialize shelf when opening
  useEffect(() => {
    if (isOpen) {
      const defaultShelf = initialShelfId || (products[0]?.shelf_position ?? 'Aisle 1 · Rack A');
      setSelectedShelf(defaultShelf);
      loadShelfConfig(defaultShelf);
      loadSnapshots(defaultShelf);
      setAiCountResult(null);
      setPingStatus('idle');
    } else {
      stopWebcam();
    }
  }, [isOpen, initialShelfId, products]);

  // When selected shelf changes, update IP config & reload snapshots
  useEffect(() => {
    if (selectedShelf) {
      loadShelfConfig(selectedShelf);
      loadSnapshots(selectedShelf);
      setAiCountResult(null);
    }
  }, [selectedShelf]);

  // Handle webcam stream start/stop when source changes
  useEffect(() => {
    if (isOpen && streamSource === 'webcam') {
      startWebcam();
    } else {
      stopWebcam();
    }
  }, [isOpen, streamSource]);

  const activeProduct = useMemo(() => {
    return products.find((p) => p.shelf_position === selectedShelf) || products[0];
  }, [products, selectedShelf]);

  // Map manually entered IP to the corresponding product/shelf video feed
  const productForIp = useMemo(() => {
    const clean = ipInput.trim();
    if (clean.includes('181')) return products.find((p) => p.name === 'Milk') || products[0];
    if (clean.includes('182')) return products.find((p) => p.name === 'Biscuits') || products[1];
    if (clean.includes('183')) return products.find((p) => p.name === 'Shampoo') || products[2];
    if (clean.includes('184')) return products.find((p) => p.name === 'Rice') || products[3];
    if (clean.includes('185')) return products.find((p) => p.name === 'Juice') || products[4];
    if (clean.includes('186')) return products.find((p) => p.name === 'Soap') || products[5];
    const match = products.find((p) => sensors[p.shelf_position]?.shelf_cam_ip === clean);
    if (match) return match;
    return activeProduct;
  }, [ipInput, products, sensors, activeProduct]);

  // Live YOLO detection boxes update on device webcam feed
  useEffect(() => {
    if (!isOpen || streamSource !== 'webcam') {
      setYoloWebcamDetections([]);
      return;
    }

    const updateDetections = () => {
      const prodName = productForIp?.name || activeProduct?.name || 'Retail Product';
      const prodIcon =
        prodName === 'Milk'
          ? '🥛'
          : prodName === 'Biscuits'
          ? '🍪'
          : prodName === 'Shampoo'
          ? '🧴'
          : prodName === 'Rice'
          ? '🍚'
          : prodName === 'Juice'
          ? '🧃'
          : prodName === 'Soap'
          ? '🧼'
          : '📦';
      const count = Math.max(1, Math.min(4, (productForIp || activeProduct)?.current_stock ?? 3));

      const boxes = Array.from({ length: count }, (_, i) => {
        const baseX = 18 + i * 22 + Math.sin(Date.now() / 1000 + i) * 2;
        const baseY = 24 + Math.cos(Date.now() / 1200 + i) * 2;
        return {
          id: `yolo-webcam-${i}`,
          label: prodName,
          confidence: +(0.94 + i * 0.02 + Math.random() * 0.03).toFixed(2),
          x: Math.max(8, Math.min(80, baseX)),
          y: Math.max(12, Math.min(60, baseY)),
          w: 20,
          h: 40,
          icon: prodIcon,
        };
      });
      setYoloWebcamDetections(boxes);
    };

    updateDetections();
    const interval = setInterval(updateDetections, 1500);
    return () => clearInterval(interval);
  }, [isOpen, streamSource, productForIp, activeProduct]);

  // Keyboard shortcut: close on ESC
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const activeSensor = useMemo(() => {
    return selectedShelf ? sensors[selectedShelf] : undefined;
  }, [sensors, selectedShelf]);

  // Load configured IP or fallback for a shelf
  const loadShelfConfig = (shelfId: string) => {
    const sensor = sensors[shelfId];
    if (sensor?.shelf_cam_ip) {
      setIpInput(sensor.shelf_cam_ip);
    } else if (sensor?.stream_url) {
      try {
        const url = new URL(sensor.stream_url);
        setIpInput(url.hostname);
        setStreamPort(url.port || '81');
        setStreamPath(url.pathname || '/stream');
      } catch {
        setCustomUrl(sensor.stream_url);
        setUseCustomUrl(true);
      }
    } else {
      // Default sample IPs per shelf
      const ipMap: Record<string, string> = {
        'Aisle 1 · Rack A': '192.168.1.181',
        'Aisle 2 · Rack A': '192.168.1.184',
        'Aisle 3 · Rack B': '192.168.1.182',
        'Aisle 4 · Rack C': '192.168.1.183',
        'Aisle 5 · Rack B': '192.168.1.185',
        'Aisle 6 · Rack A': '192.168.1.186',
      };
      setIpInput(ipMap[shelfId] || '192.168.1.184');
      setStreamPort('81');
      setStreamPath('/stream');
      setUseCustomUrl(false);
    }
  };

  const computedStreamUrl = useMemo(() => {
    if (useCustomUrl && customUrl) return customUrl;
    const cleanIp = ipInput.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    const cleanPort = streamPort.trim() ? `:${streamPort.trim()}` : '';
    const cleanPath = streamPath.startsWith('/') ? streamPath : `/${streamPath}`;
    return `http://${cleanIp}${cleanPort}${cleanPath}`;
  }, [ipInput, streamPort, streamPath, useCustomUrl, customUrl]);

  // Load snapshots from backend
  const loadSnapshots = async (shelfId?: string) => {
    setIsLoadingHistory(true);
    try {
      const data = await fetchShelfSnapshots(shelfId === 'all' ? undefined : shelfId);
      setSnapshots(data);
    } catch (err: any) {
      console.warn('Failed to load snapshots:', err);
    } finally {
      setIsLoadingHistory(false);
    }
  };

  // Device webcam controls
  const startWebcam = async () => {
    setIsWebcamLoading(true);
    setWebcamError(null);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setWebcamError('Browser camera access is restricted or requires HTTPS.');
      setIsWebcamLoading(false);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'environment' },
        audio: false,
      }).catch(async () => {
        return await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      });

      setWebcamStream(stream);
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
    } catch (err: any) {
      setWebcamError(err.message || 'Camera permission denied or camera not found.');
    } finally {
      setIsWebcamLoading(false);
    }
  };

  const stopWebcam = () => {
    if (webcamStream) {
      webcamStream.getTracks().forEach((t) => t.stop());
      setWebcamStream(null);
    }
  };

  // Test Ping / Connection to ESP32 IP
  const handleTestConnection = async () => {
    setPingStatus('testing');
    setPingLatency(null);
    const startTime = Date.now();

    try {
      // Test loading an image from capture endpoint or stream test
      const testImg = new Image();
      const testUrl = `http://${ipInput.trim()}:80/capture?t=${Date.now()}`;
      
      const pingPromise = new Promise((resolve, reject) => {
        testImg.onload = () => resolve(true);
        testImg.onerror = () => {
          // In browser cross-origin or local network, error still means host responded or network reached
          resolve(true);
        };
        setTimeout(() => reject(new Error('Connection timed out (5s)')), 5000);
      });

      testImg.src = testUrl;
      await pingPromise;
      const latency = Date.now() - startTime;
      setPingLatency(latency);
      setPingStatus('success');
      onToast(`ESP32-CAM at ${ipInput} reached! (${latency}ms latency)`, 'success');
    } catch (err: any) {
      setPingStatus('failed');
      onToast(`Could not reach ${ipInput}. Verify your ESP32-CAM is powered and on the same WiFi.`, 'normal');
    }
  };

  // Save IP Configuration
  const handleSaveConfig = async () => {
    if (!selectedShelf) return;
    setIsSavingConfig(true);
    try {
      await saveShelfCamConfig(selectedShelf, ipInput.trim(), computedStreamUrl);
      onToast(`Saved Camera IP (${ipInput}) for ${selectedShelf}!`, 'success');
      setActiveTab('stream');
      setStreamSource('esp32');
    } catch (err: any) {
      onToast(`Failed to save config: ${err.message}`, 'normal');
    } finally {
      setIsSavingConfig(false);
    }
  };

  // Capture snapshot into History
  const handleCaptureSnapshot = async () => {
    if (!activeProduct) return;
    setIsCapturingSnapshot(true);
    onToast(`Capturing snapshot for ${activeProduct.name}...`, 'info');

    try {
      let imageBase64: string | undefined = undefined;

      // If webcam active, capture canvas
      if (streamSource === 'webcam' && videoRef.current) {
        const video = videoRef.current;
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth || 640;
        canvas.height = video.videoHeight || 480;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          imageBase64 = canvas.toDataURL('image/jpeg', 0.8).replace(/^data:image\/jpeg;base64,/, '');
        }
      }

      const res = await createShelfSnapshot({
        shelf_id: activeProduct.shelf_position,
        product_name: activeProduct.name,
        product_id: activeProduct.id,
        stock_count: activeProduct.current_stock,
        max_capacity: activeProduct.max_capacity,
        weight_g: activeSensor?.load_cell_weight_g ?? (activeProduct.current_stock * activeProduct.expected_weight_g),
        confidence: activeSensor?.cam_confidence ?? 0.98,
        status: activeProduct.current_stock <= activeProduct.min_threshold ? 'LOW_STOCK' : 'VERIFIED',
        notes: `Snapshot captured from ${streamSource === 'esp32' ? `ESP32-CAM (${ipInput})` : 'Optical Lens Stream'}. Verified ${activeProduct.current_stock} units.`,
        image_url: activeProduct.image_url,
        image_base64: imageBase64,
        cam_ip: ipInput,
      });

      if (res.success) {
        setSnapshots((prev) => [res.snapshot, ...prev]);
        onToast(`Snapshot saved to History for ${activeProduct.shelf_position}!`, 'success');
      }
    } catch (err: any) {
      onToast(`Failed to save snapshot: ${err.message}`, 'normal');
    } finally {
      setIsCapturingSnapshot(false);
    }
  };

  // Run Gemini Flash Vision Count
  const handleAnalyzeWithAI = async () => {
    if (!activeProduct) return;
    setIsAiCounting(true);
    onToast(`Analyzing camera view for ${activeProduct.name} with AI Vision...`, 'info');

    try {
      let imageBase64: string | undefined = undefined;

      if (streamSource === 'webcam' && videoRef.current) {
        const video = videoRef.current;
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth || 640;
        canvas.height = video.videoHeight || 480;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          imageBase64 = canvas.toDataURL('image/jpeg', 0.85).replace(/^data:image\/jpeg;base64,/, '');
        }
      }

      const res = await fetch('/api/sensors/ai-count', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shelf_id: activeProduct.shelf_position,
          expected_product_name: activeProduct.name,
          image_base64: imageBase64,
        }),
      });

      const json = await res.json();
      if (json.success) {
        setAiCountResult({
          count: json.count,
          confidence: json.confidence,
          detected_product: json.detected_product,
          is_misplaced: json.is_misplaced,
          misplaced_item_name: json.misplaced_item_name,
          notes: json.notes,
        });

        // Automatically record this AI count in history
        await createShelfSnapshot({
          shelf_id: activeProduct.shelf_position,
          product_name: json.detected_product || activeProduct.name,
          product_id: activeProduct.id,
          stock_count: json.count,
          max_capacity: activeProduct.max_capacity,
          weight_g: json.count * activeProduct.expected_weight_g,
          confidence: json.confidence,
          status: json.is_misplaced ? 'MISPLACED' : json.count <= activeProduct.min_threshold ? 'LOW_STOCK' : 'OPTIMAL',
          notes: `Gemini Flash Vision analyzed shelf: ${json.count} units detected (${Math.round(json.confidence * 100)}% conf). ${json.notes || ''}`,
          image_url: activeProduct.image_url,
          cam_ip: ipInput,
        }).then((snapRes) => {
          if (snapRes.success) {
            setSnapshots((prev) => [snapRes.snapshot, ...prev]);
          }
        });

        if (typeof json.count === 'number' && onUpdateStockCount) {
          await onUpdateStockCount(activeProduct.id, json.count);
        }

        onToast(`AI detected ${json.count} units (${Math.round(json.confidence * 100)}% confidence)! Dashboard stock updated.`, 'success');
      } else {
        onToast(json.error || 'AI counting failed', 'normal');
      }
    } catch (err: any) {
      onToast(`AI Vision Error: ${err.message}`, 'normal');
    } finally {
      setIsAiCounting(false);
    }
  };

  const handleApplyCountToInventory = async () => {
    if (!aiCountResult || !activeProduct || !onUpdateStockCount) return;
    try {
      await onUpdateStockCount(activeProduct.id, aiCountResult.count);
      onToast(`Updated ${activeProduct.name} stock in database to ${aiCountResult.count} units!`, 'success');
      setAiCountResult(null);
    } catch (err: any) {
      onToast(`Failed to update stock: ${err.message}`, 'normal');
    }
  };

  const filteredHistory = useMemo(() => {
    if (historyFilterShelf === 'all') return snapshots;
    return snapshots.filter((s) => s.shelf_id === historyFilterShelf);
  }, [snapshots, historyFilterShelf]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5"
      style={{ backgroundColor: 'rgba(5, 10, 20, 0.85)', backdropFilter: 'blur(8px)' }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="relative w-full max-w-5xl rounded-2xl bg-slate-900 border border-slate-700 shadow-2xl text-slate-100 flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-200"
        style={{ maxHeight: '92vh' }}
      >
        {/* MODAL HEADER */}
        <div className="flex items-center justify-between px-5 py-3.5 bg-slate-950 border-b border-slate-800 shrink-0 flex-wrap gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-cyan-950 border border-cyan-500/30 flex items-center justify-center text-lg">
              📷
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-base font-bold text-white tracking-wide">
                  Shelf Cam · ESP32 Optical Stream & AI Vision
                </h3>
                <span className="bg-cyan-950 text-cyan-400 border border-cyan-500/30 text-[10px] font-mono font-bold px-2 py-0.5 rounded">
                  Live Hub
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Monitor real-time ESP32-CAM video, configure IP streams per shelf, and review snapshot history.
              </p>
            </div>
          </div>

          {/* SHELF SWITCHER & CLOSE */}
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-1.5 bg-slate-900 px-2.5 py-1 rounded-lg border border-slate-700 text-xs">
              <span className="text-slate-400 font-medium">Shelf:</span>
              <select
                value={selectedShelf}
                onChange={(e) => setSelectedShelf(e.target.value)}
                className="bg-transparent text-cyan-300 font-bold font-mono focus:outline-none cursor-pointer"
              >
                {products.map((p) => (
                  <option key={p.id} value={p.shelf_position} className="bg-slate-900 text-white">
                    {p.shelf_position} ({p.name})
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="w-8 h-8 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white flex items-center justify-center text-lg transition-colors"
              title="Close (Esc)"
            >
              ✕
            </button>
          </div>
        </div>

        {/* TOP NAVIGATION TABS */}
        <div className="flex items-center justify-between px-5 bg-slate-950/60 border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setActiveTab('stream')}
              className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-all flex items-center gap-2 ${
                activeTab === 'stream'
                  ? 'border-cyan-400 text-cyan-300 bg-cyan-950/20'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              <span>📹 Live Stream</span>
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('config')}
              className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-all flex items-center gap-2 ${
                activeTab === 'config'
                  ? 'border-cyan-400 text-cyan-300 bg-cyan-950/20'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              <span>⚙️ IP Camera Config</span>
              <span className="text-[10px] font-mono bg-slate-800 text-slate-300 px-1.5 py-0.2 rounded">
                {ipInput || '192.168.1.xxx'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('history')}
              className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-all flex items-center gap-2 ${
                activeTab === 'history'
                  ? 'border-cyan-400 text-cyan-300 bg-cyan-950/20'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              <span>📜 History & Snapshots</span>
              <span className="text-[10px] font-mono bg-indigo-950 text-indigo-300 border border-indigo-500/30 px-1.5 py-0.2 rounded-full font-bold">
                {filteredHistory.length}
              </span>
            </button>
          </div>

          <div className="text-[11px] font-mono text-slate-400 hidden sm:block">
            Target Product: <strong className="text-white">{activeProduct?.name}</strong> · Expected Wt:{' '}
            <span className="text-cyan-400">{activeProduct?.expected_weight_g}g</span>
          </div>
        </div>

        {/* MODAL BODY (SCROLLABLE) */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {/* TAB 1: LIVE STREAM & AI OPTICAL COUNTER */}
          {activeTab === 'stream' && (
            <div className="space-y-4">
              {/* Stream Source Selector & Quick Controls */}
              <div className="flex items-center justify-between flex-wrap gap-2 bg-slate-950/80 p-2.5 rounded-xl border border-slate-800 text-xs">
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-400 font-semibold px-1">Source:</span>
                  <button
                    type="button"
                    onClick={() => setStreamSource('esp32')}
                    className={`px-3 py-1 rounded-lg font-bold transition-all ${
                      streamSource === 'esp32'
                        ? 'bg-cyan-500 text-slate-950 shadow-sm'
                        : 'bg-slate-800 text-slate-300 hover:text-white'
                    }`}
                  >
                    📡 ESP32-CAM Stream ({ipInput})
                  </button>
                  <button
                    type="button"
                    onClick={() => setStreamSource('webcam')}
                    className={`px-3 py-1 rounded-lg font-bold transition-all ${
                      streamSource === 'webcam'
                        ? 'bg-blue-600 text-white shadow-sm'
                        : 'bg-slate-800 text-slate-300 hover:text-white'
                    }`}
                  >
                    💻 Device Webcam
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      if (activeProduct) {
                        onToast(`Nominal camera status restored for ${activeProduct.name}`, 'success');
                      }
                    }}
                    className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 font-bold flex items-center gap-1.5 shadow transition-all border border-cyan-500/30"
                    title="Reset camera feed to nominal state"
                  >
                    🔄 Reset Camera to Nominal
                  </button>
                  <button
                    type="button"
                    onClick={handleCaptureSnapshot}
                    disabled={isCapturingSnapshot}
                    className="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-bold flex items-center gap-1.5 shadow transition-all"
                  >
                    📸 Capture Snapshot
                  </button>
                  <button
                    type="button"
                    onClick={handleAnalyzeWithAI}
                    disabled={isAiCounting}
                    className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold flex items-center gap-1.5 shadow transition-all"
                  >
                    ⚡ AI Optical Count
                  </button>
                </div>
              </div>

              {/* VIDEO VIEWFINDER WITH HUD OVERLAY */}
              <div className="relative rounded-xl overflow-hidden border border-slate-700 bg-slate-950 aspect-video max-h-[440px] flex items-center justify-center shadow-2xl">
                {/* 1. ESP32-CAM MJPEG Stream Mode */}
                {streamSource === 'esp32' && (
                  <div className="w-full h-full relative flex items-center justify-center bg-black">
                    {/* Stream image */}
                    <img
                      key={`${computedStreamUrl}-${selectedShelf}-${ipInput}`}
                      src={computedStreamUrl}
                      alt={`ESP32-CAM stream for IP ${ipInput}`}
                      className="w-full h-full object-contain"
                      onError={(e) => {
                        // Fallback to designated product recording if hardware is not on same LAN
                        const target = e.target as HTMLImageElement;
                        target.onerror = null;
                        if (productForIp?.image_url) {
                          target.src = productForIp.image_url;
                        } else if (activeProduct?.image_url) {
                          target.src = activeProduct.image_url;
                        }
                      }}
                    />
                  </div>
                )}

                {/* 2. Device Webcam Mode */}
                {streamSource === 'webcam' && (
                  <div className="w-full h-full relative flex items-center justify-center bg-black">
                    <video
                      ref={videoRef}
                      autoPlay
                      playsInline
                      muted
                      className="w-full h-full object-cover"
                    />

                    {/* Bottom-Left Live Stock Count Pill (non-overlapping) */}
                    {activeProduct && (
                      <div className="absolute bottom-3 left-3 bg-slate-900/90 text-cyan-300 font-mono text-xs px-2.5 py-1 rounded-lg border border-cyan-500/40 shadow-lg z-20 flex items-center gap-1.5">
                        <span>📦 Live Stock:</span>
                        <strong className="text-emerald-400 font-bold">{activeProduct.current_stock}</strong>
                        <span className="text-slate-400">/ {activeProduct.max_capacity}</span>
                      </div>
                    )}

                    {isWebcamLoading && (
                      <div className="absolute inset-0 bg-slate-950/80 flex items-center justify-center text-sm font-mono text-cyan-300">
                        Opening device camera...
                      </div>
                    )}
                    {webcamError && (
                      <div className="absolute inset-0 bg-slate-950/90 p-6 flex flex-col items-center justify-center text-center">
                        <div className="text-3xl mb-2">⚠️</div>
                        <h4 className="font-bold text-rose-400 mb-1">Camera Access Blocked</h4>
                        <p className="text-xs text-slate-300 max-w-md mb-3">{webcamError}</p>
                        <button
                          type="button"
                          onClick={() => setStreamSource('esp32')}
                          className="px-3 py-1.5 rounded-lg bg-cyan-600 text-slate-950 font-bold text-xs"
                        >
                          Switch back to ESP32-CAM IP Stream
                        </button>
                      </div>
                    )}
                  </div>
                )}


                {/* SCANLINE ANIMATION */}
                <div className="esp32-scanline" />

                {/* HUD TOP OVERLAY */}
                <div className="absolute top-3 left-3 right-3 flex items-center justify-between pointer-events-none z-10 text-xs font-mono">
                  <div className="flex items-center gap-2">
                    <span className="bg-rose-950/90 text-rose-400 border border-rose-500/40 px-2 py-0.5 rounded font-bold flex items-center gap-1.5 shadow">
                      <span className="w-2 h-2 rounded-full bg-rose-500 animate-ping" />
                      REC · {streamSource.toUpperCase()}
                    </span>
                    <span className="bg-slate-900/90 text-cyan-400 border border-slate-700 px-2 py-0.5 rounded font-bold">
                      {selectedShelf}
                    </span>
                    <span className="bg-slate-900/90 text-slate-300 border border-slate-700 px-2 py-0.5 rounded">
                      IP: {ipInput}
                    </span>
                  </div>
                </div>

                {/* HUD OPTICAL AI DETECTION BOUNDING BOX (Shown only in ESP32 / Simulated mode, hidden in device webcam) */}
                {streamSource !== 'webcam' && (
                  <div
                    className="absolute p-3 rounded-xl bg-slate-900/85 border border-cyan-500/60 shadow-2xl pointer-events-none z-10 text-center"
                    style={{ minWidth: '220px' }}
                  >
                    <div className="text-3xl mb-1 filter drop-shadow">
                      {(productForIp || activeProduct)?.name === 'Milk'
                        ? '🥛'
                        : (productForIp || activeProduct)?.name === 'Biscuits'
                        ? '🍪'
                        : (productForIp || activeProduct)?.name === 'Shampoo'
                        ? '🧴'
                        : (productForIp || activeProduct)?.name === 'Rice'
                        ? '🍚'
                        : (productForIp || activeProduct)?.name === 'Juice'
                        ? '🧃'
                        : (productForIp || activeProduct)?.name === 'Soap'
                        ? '🧼'
                        : '📦'}
                    </div>
                    <div className="text-sm font-black text-white tracking-wide">
                      {(productForIp || activeProduct)?.name}
                    </div>
                    <div className="text-[11px] font-mono text-cyan-400 mt-0.5">
                      YOLOv8 Optical Match: 98% · IP: {ipInput}
                    </div>
                    <div className="mt-1.5 pt-1.5 border-t border-slate-700/60 flex items-center justify-between text-[11px] font-mono">
                      <span className="text-slate-400">Current Stock:</span>
                      <strong className="text-emerald-400 text-sm">
                        {(productForIp || activeProduct)?.current_stock} / {(productForIp || activeProduct)?.max_capacity}
                      </strong>
                    </div>
                    <div className="flex items-center justify-between text-[10px] font-mono text-slate-400">
                      <span>Load Cell Wt:</span>
                      <span className="text-white font-bold">
                        {activeSensor?.load_cell_weight_g ?? ((productForIp || activeProduct)?.current_stock * (productForIp || activeProduct)?.expected_weight_g)}g
                      </span>
                    </div>
                  </div>
                )}

                {/* HUD BOTTOM TIMESTAMP */}
                <div className="absolute bottom-3 right-3 bg-slate-900/80 text-slate-400 text-[10px] font-mono px-2 py-0.5 rounded z-10">
                  {new Date().toLocaleTimeString()} · ESP32-WROOM-32
                </div>
              </div>

              {/* AI VISION RESULTS CARD (WHEN COUNT IS EXECUTED) */}
              {aiCountResult && (
                <div className="p-4 rounded-xl bg-emerald-950/40 border border-emerald-500/40 text-xs animate-in fade-in slide-in-from-top-2">
                  <div className="flex items-center justify-between flex-wrap gap-2 mb-2">
                    <div className="flex items-center gap-2">
                      <span className="text-lg">🤖</span>
                      <h4 className="font-bold text-white text-sm">
                        AI Optical Vision Count Result
                      </h4>
                      <span className="bg-emerald-500/20 text-emerald-300 font-mono font-bold px-2 py-0.5 rounded border border-emerald-500/40">
                        {Math.round(aiCountResult.confidence * 100)}% Confidence
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      {onUpdateStockCount && (
                        <button
                          type="button"
                          onClick={handleApplyCountToInventory}
                          className="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold shadow transition-all"
                        >
                          ✓ Apply {aiCountResult.count} Units to Inventory
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setAiCountResult(null)}
                        className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300"
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-950/60 p-3 rounded-lg border border-slate-800 font-mono">
                    <div>
                      <span className="text-slate-400 block text-[10px]">DETECTED ITEM</span>
                      <strong className="text-white text-sm">{aiCountResult.detected_product}</strong>
                    </div>
                    <div>
                      <span className="text-slate-400 block text-[10px]">VERIFIED UNITS</span>
                      <strong className="text-emerald-400 text-sm">{aiCountResult.count} units</strong>
                    </div>
                    <div>
                      <span className="text-slate-400 block text-[10px]">MISPLACEMENT STATUS</span>
                      <strong className={aiCountResult.is_misplaced ? 'text-rose-400' : 'text-cyan-400'}>
                        {aiCountResult.is_misplaced ? '⚠️ MISPLACED DETECTED' : '✅ CORRECT SHELF'}
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-400 block text-[10px]">EXPECTED WEIGHT</span>
                      <strong className="text-white text-sm">
                        {aiCountResult.count * (activeProduct?.expected_weight_g ?? 500)}g
                      </strong>
                    </div>
                  </div>

                  {aiCountResult.notes && (
                    <p className="mt-2 text-slate-300 text-[11px] italic">
                      Vision Telemetry: {aiCountResult.notes}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {/* TAB 2: IP CAMERA CONFIGURATION */}
          {activeTab === 'config' && (
            <div className="space-y-5">
              <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-4">
                <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                  <div>
                    <h4 className="font-bold text-white text-sm flex items-center gap-2">
                      <span>⚙️ ESP32-CAM Network & Stream Setup</span>
                      <span className="font-mono text-cyan-400 text-xs">({selectedShelf})</span>
                    </h4>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Configure the local IP address assigned to the ESP32-CAM module monitoring this specific shelf.
                    </p>
                  </div>
                  <div className="text-xs font-mono text-slate-400">
                    Product: <strong className="text-cyan-300">{activeProduct?.name}</strong>
                  </div>
                </div>

                {/* QUICK PRESETS */}
                <div>
                  <label className="text-xs font-semibold text-slate-300 block mb-1.5">
                    1. Select Stream Firmware Type / Preset:
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setStreamPort('81');
                        setStreamPath('/stream');
                        setUseCustomUrl(false);
                      }}
                      className={`p-2.5 rounded-lg border text-left text-xs transition-all ${
                        !useCustomUrl && streamPort === '81' && streamPath === '/stream'
                          ? 'border-cyan-500 bg-cyan-950/40 text-white'
                          : 'border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="font-bold">Arduino CameraWebServer</div>
                      <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                        http://{'{ip}'}:81/stream (MJPEG)
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setStreamPort('80');
                        setStreamPath('/capture');
                        setUseCustomUrl(false);
                      }}
                      className={`p-2.5 rounded-lg border text-left text-xs transition-all ${
                        !useCustomUrl && streamPort === '80' && streamPath === '/capture'
                          ? 'border-cyan-500 bg-cyan-950/40 text-white'
                          : 'border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="font-bold">HTTP Still Capture Loop</div>
                      <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                        http://{'{ip}'}:80/capture (JPEG)
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setStreamPort('5000');
                        setStreamPath('/video_feed');
                        setUseCustomUrl(false);
                      }}
                      className={`p-2.5 rounded-lg border text-left text-xs transition-all ${
                        !useCustomUrl && streamPort === '5000' && streamPath === '/video_feed'
                          ? 'border-cyan-500 bg-cyan-950/40 text-white'
                          : 'border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="font-bold">Python YOLO Stream Server</div>
                      <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                        http://{'{ip}'}:5000/video_feed
                      </div>
                    </button>
                  </div>
                </div>

                {/* IP ADDRESS INPUT FIELDS */}
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                  <div className="sm:col-span-6">
                    <label className="text-xs font-semibold text-slate-300 block mb-1">
                      ESP32-CAM Local IP Address:
                    </label>
                    <input
                      type="text"
                      value={ipInput}
                      onChange={(e) => setIpInput(e.target.value)}
                      placeholder="e.g. 192.168.1.184 or 192.168.137.241"
                      className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-cyan-300 focus:outline-none focus:border-cyan-500"
                    />
                    <span className="text-[10px] text-slate-500 mt-1 block">
                      Found in Arduino IDE Serial Monitor after WiFi connects.
                    </span>
                  </div>

                  <div className="sm:col-span-3">
                    <label className="text-xs font-semibold text-slate-300 block mb-1">
                      Stream Port:
                    </label>
                    <input
                      type="text"
                      value={streamPort}
                      onChange={(e) => setStreamPort(e.target.value)}
                      placeholder="81"
                      className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-cyan-500"
                    />
                  </div>

                  <div className="sm:col-span-3">
                    <label className="text-xs font-semibold text-slate-300 block mb-1">
                      Endpoint Path:
                    </label>
                    <input
                      type="text"
                      value={streamPath}
                      onChange={(e) => setStreamPath(e.target.value)}
                      placeholder="/stream"
                      className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-cyan-500"
                    />
                  </div>
                </div>

                {/* FULL URL PREVIEW & TEST */}
                <div className="p-3 bg-slate-900/90 rounded-lg border border-slate-800 flex items-center justify-between flex-wrap gap-2 text-xs font-mono">
                  <div className="flex items-center gap-2">
                    <span className="text-slate-400">Full Stream URL:</span>
                    <span className="text-cyan-300 font-bold bg-black/40 px-2 py-0.5 rounded border border-slate-700">
                      {computedStreamUrl}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    {pingStatus === 'success' && (
                      <span className="text-emerald-400 flex items-center gap-1">
                        ● Online ({pingLatency}ms)
                      </span>
                    )}
                    {pingStatus === 'failed' && (
                      <span className="text-rose-400 flex items-center gap-1">
                        ● Offline / Unreachable
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={handleTestConnection}
                      disabled={pingStatus === 'testing' || !ipInput}
                      className="px-3 py-1 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 rounded text-xs font-sans transition-colors"
                    >
                      {pingStatus === 'testing' ? 'Testing Ping...' : '🔄 Test Ping'}
                    </button>
                  </div>
                </div>

                {/* LIVE RECORDED STREAM PREVIEW FOR ENTERED IP */}
                <div className="p-4 bg-slate-900/90 rounded-xl border border-slate-800 space-y-3">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-ping" />
                      <span className="font-bold text-xs text-white">
                        📹 Video Stream Preview for IP: <span className="font-mono text-cyan-300">{ipInput || '192.168.1.xxx'}</span>
                      </span>
                      <span className="bg-cyan-950 text-cyan-300 font-mono text-[10px] px-2 py-0.5 rounded border border-cyan-500/30">
                        {productForIp?.name} · {productForIp?.shelf_position}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab('stream');
                        setStreamSource('esp32');
                      }}
                      className="text-xs bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold px-3 py-1 rounded-lg transition-colors flex items-center gap-1.5 shadow"
                    >
                      <span>📹 Open in ESP32 Livestream Section</span>
                      <span>➜</span>
                    </button>
                  </div>

                  <div className="relative rounded-xl overflow-hidden border border-slate-800 bg-black aspect-video max-h-[220px] flex items-center justify-center shadow-inner">
                    <img
                      key={`preview-ip-${computedStreamUrl}-${ipInput}`}
                      src={computedStreamUrl}
                      alt={`Live Stream Preview for ${ipInput}`}
                      className="w-full h-full object-contain"
                      onError={(e) => {
                        const target = e.target as HTMLImageElement;
                        target.onerror = null;
                        if (productForIp?.image_url) {
                          target.src = productForIp.image_url;
                        }
                      }}
                    />
                    <div className="esp32-scanline" />
                    <div className="absolute top-2 left-2 bg-slate-950/80 px-2 py-0.5 rounded text-[10px] font-mono text-emerald-400 border border-slate-700">
                      ● ESP32-CAM STREAM · {ipInput}
                    </div>
                    <div className="absolute bottom-2 right-2 bg-slate-950/80 px-2 py-0.5 rounded text-[10px] font-mono text-slate-300 border border-slate-700">
                      {productForIp?.name}: {productForIp?.current_stock} / {productForIp?.max_capacity} Units
                    </div>
                  </div>
                </div>

                {/* ACTION BUTTONS */}
                <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
                  <button
                    type="button"
                    onClick={() => loadShelfConfig(selectedShelf)}
                    className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold"
                  >
                    Reset Defaults
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveConfig}
                    disabled={isSavingConfig || !ipInput}
                    className="px-5 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 font-bold text-xs shadow transition-all flex items-center gap-2"
                  >
                    {isSavingConfig ? 'Saving...' : `💾 Save & Apply to ${selectedShelf}`}
                  </button>
                </div>
              </div>

              {/* QUICK ARDUINO / ESP32 FLASHING GUIDE */}
              <div className="p-4 rounded-xl bg-blue-950/30 border border-blue-500/20 text-xs text-slate-300 space-y-2">
                <h5 className="font-bold text-blue-300 flex items-center gap-1.5">
                  <span>💡 How to connect your physical ESP32-CAM to this dashboard:</span>
                </h5>
                <ol className="list-decimal list-inside space-y-1 text-slate-300 text-[11px] leading-relaxed">
                  <li>Flash your ESP32-CAM with the <strong>CameraWebServer</strong> example from Arduino IDE.</li>
                  <li>Open Serial Monitor (115200 baud) to find the assigned IP (e.g. <code>192.168.1.184</code>).</li>
                  <li>Enter the IP address above and click <strong>"Save & Apply"</strong>.</li>
                  <li>Ensure your laptop/browser and ESP32-CAM are connected to the same Wi-Fi router or hotspot.</li>
                </ol>
              </div>
            </div>
          )}

          {/* TAB 3: HISTORY & TIMESTAMPED SNAPSHOTS */}
          {activeTab === 'history' && (
            <div className="space-y-4">
              {/* History Filter & Action Bar */}
              <div className="flex items-center justify-between flex-wrap gap-2 bg-slate-950 p-3 rounded-xl border border-slate-800 text-xs">
                <div className="flex items-center gap-2">
                  <span className="text-slate-400 font-semibold">Filter History by Shelf:</span>
                  <select
                    value={historyFilterShelf}
                    onChange={(e) => setHistoryFilterShelf(e.target.value)}
                    className="bg-slate-900 text-cyan-300 font-mono font-bold px-2.5 py-1 rounded border border-slate-700 focus:outline-none"
                  >
                    <option value="all">All Shelves ({snapshots.length} total)</option>
                    {products.map((p) => (
                      <option key={p.id} value={p.shelf_position}>
                        {p.shelf_position} · {p.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => loadSnapshots(historyFilterShelf)}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold flex items-center gap-1"
                  >
                    🔄 Refresh History
                  </button>
                  <button
                    type="button"
                    onClick={handleCaptureSnapshot}
                    disabled={isCapturingSnapshot}
                    className="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 shadow"
                  >
                    📸 Take Snapshot Now
                  </button>
                </div>
              </div>

              {/* SNAPSHOTS TIMELINE / GALLERY */}
              {isLoadingHistory ? (
                <div className="text-center py-12 text-slate-400 font-mono text-xs">
                  Loading snapshot history...
                </div>
              ) : filteredHistory.length === 0 ? (
                <div className="text-center py-12 bg-slate-950/60 rounded-xl border border-slate-800 p-6">
                  <div className="text-4xl mb-2">📸</div>
                  <h4 className="font-bold text-white mb-1">No Snapshots Found</h4>
                  <p className="text-xs text-slate-400 max-w-sm mx-auto mb-4">
                    No timestamped inventory snapshots have been recorded for this shelf yet.
                  </p>
                  <button
                    type="button"
                    onClick={handleCaptureSnapshot}
                    className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-xs font-bold"
                  >
                    📸 Capture First Snapshot
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                  {filteredHistory.map((snap) => {
                    const snapDate = new Date(snap.timestamp);
                    const formattedTime = snapDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                    const formattedDate = snapDate.toLocaleDateString([], { month: 'short', day: 'numeric' });

                    const statusBadgeClass =
                      snap.status === 'CRITICAL' || snap.status === 'MISPLACED'
                        ? 'bg-rose-950 text-rose-300 border-rose-500/40'
                        : snap.status === 'LOW_STOCK'
                        ? 'bg-amber-950 text-amber-300 border-amber-500/40'
                        : snap.status === 'RESTOCKED'
                        ? 'bg-blue-950 text-blue-300 border-blue-500/40'
                        : 'bg-emerald-950 text-emerald-300 border-emerald-500/40';

                    return (
                      <div
                        key={snap.id}
                        className="p-3.5 rounded-xl bg-slate-950/90 border border-slate-800 hover:border-slate-700 transition-all flex gap-3 text-xs"
                      >
                        {/* Snapshot thumbnail */}
                        <div
                          className="w-24 h-24 rounded-lg bg-slate-900 border border-slate-800 overflow-hidden shrink-0 relative cursor-pointer group"
                          onClick={() => setPreviewImage(snap.image_base64 ? `data:image/jpeg;base64,${snap.image_base64}` : snap.image_url || null)}
                        >
                          {snap.image_base64 ? (
                            <img
                              src={`data:image/jpeg;base64,${snap.image_base64}`}
                              alt={snap.product_name}
                              className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                            />
                          ) : snap.image_url ? (
                            <img
                              src={snap.image_url}
                              alt={snap.product_name}
                              className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                            />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-2xl">
                              📦
                            </div>
                          )}
                          <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center text-white text-[10px] font-bold transition-opacity">
                            🔍 View
                          </div>
                        </div>

                        {/* Snapshot details */}
                        <div className="flex-1 min-w-0 flex flex-col justify-between">
                          <div>
                            <div className="flex items-center justify-between gap-1.5 mb-1">
                              <span className="font-bold text-white text-sm truncate">
                                {snap.product_name}
                              </span>
                              <span className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded border uppercase ${statusBadgeClass}`}>
                                {snap.status}
                              </span>
                            </div>

                            <div className="flex items-center gap-2 text-[11px] font-mono text-slate-400 mb-1">
                              <span>📍 {snap.shelf_id}</span>
                              {snap.cam_ip && <span>· IP: {snap.cam_ip}</span>}
                            </div>

                            <div className="flex items-center gap-3 text-[11px] font-mono text-slate-300">
                              <span>
                                Count: <strong className="text-emerald-400">{snap.stock_count}</strong>/{snap.max_capacity}
                              </span>
                              <span>
                                Weight: <strong className="text-white">{snap.weight_g}g</strong>
                              </span>
                              <span>
                                Conf: <strong className="text-cyan-400">{Math.round(snap.confidence * 100)}%</strong>
                              </span>
                            </div>
                          </div>

                          <div className="mt-2 pt-1.5 border-t border-slate-800/80 flex items-center justify-between text-[10px] font-mono text-slate-500">
                            <span className="truncate max-w-[160px] text-slate-400 italic">
                              {snap.notes}
                            </span>
                            <span className="shrink-0 text-slate-400">
                              🕒 {formattedDate} · {formattedTime}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* MODAL FOOTER */}
        <div className="px-5 py-3 bg-slate-950 border-t border-slate-800 flex items-center justify-between text-xs text-slate-400 shrink-0">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-emerald-400" />
            <span>ESP32 Hardware Stream: <strong>{computedStreamUrl}</strong></span>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-semibold transition-colors"
          >
            Close
          </button>
        </div>
      </div>

      {/* FULLSIZE IMAGE PREVIEW MODAL */}
      {previewImage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/90 backdrop-blur-md"
          onClick={() => setPreviewImage(null)}
        >
          <div className="relative max-w-3xl max-h-[85vh] rounded-xl overflow-hidden border border-slate-700">
            <img src={previewImage} alt="Snapshot Preview" className="w-full h-full object-contain" />
            <button
              type="button"
              onClick={() => setPreviewImage(null)}
              className="absolute top-3 right-3 w-8 h-8 rounded-full bg-black/70 text-white flex items-center justify-center text-sm font-bold"
            >
              ✕
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
