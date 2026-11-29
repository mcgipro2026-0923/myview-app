import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Cast, Eye, X } from 'lucide-react';
import { CapturesGallery } from './components/CapturesGallery';
import { CastController } from './components/CastController';
import { DeviceSidebar } from './components/DeviceSidebar';
import { MirrorStage } from './components/MirrorStage';
import { OfflineIndicator } from './components/OfflineIndicator';
import { TopBar } from './components/TopBar';
import { ViewersGridView } from './components/ViewersGridView';
import { WhiteboardView } from './components/WhiteboardView';
import { useMyViewSocket } from './hooks/useMyViewSocket';
import { useViewerCameras } from './hooks/useViewerCameras';
import { useWebRTCStream } from './hooks/useWebRTCStream';
import type {
  CaptureItem,
  CaptureSource,
  DeviceType,
  QualityPreset,
  StudioTab,
} from './types/myview';

function detectDeviceType(): DeviceType {
  if (typeof navigator === 'undefined') return 'desktop';
  const ua = navigator.userAgent.toLowerCase();
  if (/ipad|tablet/.test(ua)) return 'tablet';
  if (/iphone|android|mobile/.test(ua)) return 'mobile';
  return 'desktop';
}

function getDefaultDeviceName(type: DeviceType): string {
  if (type === 'mobile') return 'Phone Sender';
  if (type === 'tablet') return 'Tablet Display';
  return 'Desktop Studio';
}

function formatPin(pin: string): string {
  if (pin.length !== 6) return pin || '------';
  return `${pin.slice(0, 3)} ${pin.slice(3, 6)}`;
}

function ViewerAudioSink({
  stream,
  muted,
}: {
  stream: MediaStream;
  muted: boolean;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.srcObject = stream;
    el.muted = muted;
    el.play().catch(() => {});
  }, [stream, muted]);

  return <audio ref={audioRef} autoPlay playsInline muted={muted} className="hidden" />;
}

export default function App() {
  const deviceType = useMemo(() => detectDeviceType(), []);

  const [deviceName, setDeviceName] = useState<string>(() => {
    const saved = localStorage.getItem('myview_device_name');
    return saved || getDefaultDeviceName(deviceType);
  });

  const [darkMode, setDarkMode] = useState<boolean>(() => {
    return localStorage.getItem('myview_dark_mode') === 'true';
  });

  const [activeTab, setActiveTab] = useState<StudioTab>('mirror');
  const [joinPinParam, setJoinPinParam] = useState<string>('');
  const [pendingInvitePin, setPendingInvitePin] = useState<string>('');
  const [inviteOrigin, setInviteOrigin] = useState<string>(() =>
    typeof window !== 'undefined' ? window.location.origin : ''
  );
  const [captures, setCaptures] = useState<CaptureItem[]>([]);
  const [mutedViewers, setMutedViewers] = useState<Record<string, boolean>>({});
  const autoJoinedPinRef = useRef<string>('');

  // Pending cast configuration awaiting server `cast:ready` or `broadcast:started`
  const pendingCastRef = useRef<{
    stream: MediaStream;
    quality: QualityPreset;
  } | null>(null);

  // Sync dark mode class on <html>
  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    localStorage.setItem('myview_dark_mode', String(darkMode));
  }, [darkMode]);

  useEffect(() => {
    localStorage.setItem('myview_device_name', deviceName);
  }, [deviceName]);

  // Parse ?join=PIN when opened from QR code or invite link
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const join = params.get('join');
    if (join) {
      const cleaned = join.replace(/\D/g, '').slice(0, 6);
      if (cleaned.length === 6) {
        setJoinPinParam(cleaned);
        setPendingInvitePin(cleaned);
      }
    }
  }, []);

  // Forward declare socket payload sender via ref so WebRTC hooks can use it cleanly
  const socketSendRef = useRef<(payload: Record<string, unknown>) => void>(() => {});
  const stopSocketCastRef = useRef<() => void>(() => {});

  const webrtc = useWebRTCStream({
    sendPayload: useCallback((payload: Record<string, unknown>) => {
      socketSendRef.current(payload);
    }, []),
    onStreamEndedLocally: useCallback(() => {
      stopSocketCastRef.current();
    }, []),
  });

  const viewerCams = useViewerCameras({
    sendPayload: useCallback((payload: Record<string, unknown>) => {
      socketSendRef.current(payload);
    }, []),
  });

  const socket = useMyViewSocket({
    deviceName,
    deviceType,
    onWebRTCOffer: useCallback(
      (fromId, sdp) => {
        webrtc.handleIncomingOffer(fromId, sdp);
      },
      [webrtc]
    ),
    onWebRTCAnswer: useCallback(
      (fromId, sdp) => {
        webrtc.handleIncomingAnswer(fromId, sdp);
      },
      [webrtc]
    ),
    onWebRTCIce: useCallback(
      (fromId, candidate) => {
        webrtc.handleIncomingIce(fromId, candidate);
      },
      [webrtc]
    ),
    onCamOffer: useCallback(
      (fromId, sdp) => {
        viewerCams.handleIncomingCamOffer(fromId, sdp);
      },
      [viewerCams]
    ),
    onCamAnswer: useCallback(
      (fromId, sdp) => {
        viewerCams.handleIncomingCamAnswer(fromId, sdp);
      },
      [viewerCams]
    ),
    onCamIce: useCallback(
      (fromId, candidate) => {
        viewerCams.handleIncomingCamIce(fromId, candidate);
      },
      [viewerCams]
    ),
    onCamStop: useCallback(
      (fromId) => {
        viewerCams.removeViewerCam(fromId);
      },
      [viewerCams]
    ),
    onCastReady: useCallback(
      (peer) => {
        const pending = pendingCastRef.current;
        if (pending) {
          webrtc.startOfferToPeer(peer.id, pending.stream, pending.quality);
          pendingCastRef.current = null;
        }
      },
      [webrtc]
    ),
    onBroadcastStarted: useCallback(
      (_roomId, roomViewers) => {
        const pending = pendingCastRef.current;
        if (pending && roomViewers.length > 0) {
          for (const viewer of roomViewers) {
            webrtc.startOfferToPeer(viewer.clientId, pending.stream, pending.quality);
          }
        }
        pendingCastRef.current = null;
      },
      [webrtc]
    ),
    onViewerJoined: useCallback(
      (viewer) => {
        webrtc.startOfferToPeer(viewer.clientId);
      },
      [webrtc]
    ),
    onViewerLeft: useCallback(
      (viewerId) => {
        webrtc.removePeer(viewerId);
        viewerCams.removeViewerCam(viewerId);
      },
      [viewerCams, webrtc]
    ),
    onCastIncoming: useCallback(() => {
      setPendingInvitePin('');
      setActiveTab('mirror');
    }, []),
    onCastEnded: useCallback(() => {
      pendingCastRef.current = null;
      webrtc.stopAll();
      viewerCams.resetAllViewerCams();
    }, [viewerCams, webrtc]),
  });

  socketSendRef.current = socket.sendPayload;
  stopSocketCastRef.current = socket.stopCastSession;

  // Auto-join broadcast automatically when opened via ?join=PIN and that host is broadcasting
  useEffect(() => {
    if (!socket.connected || !pendingInvitePin || socket.activePeer) return;
    if (autoJoinedPinRef.current === pendingInvitePin) return;

    const targetHost = socket.devices.find((d) => d.pin === pendingInvitePin);
    if (targetHost?.isHosting) {
      autoJoinedPinRef.current = pendingInvitePin;
      socket.joinBroadcastByDeviceId(targetHost.clientId);
    }
  }, [socket, pendingInvitePin]);

  const isSessionActive = Boolean(
    socket.activePeer || webrtc.localStream || webrtc.remoteStream
  );

  const handleEndSession = useCallback(() => {
    pendingCastRef.current = null;
    webrtc.stopAll();
    viewerCams.resetAllViewerCams();
    socket.stopCastSession();
  }, [socket, viewerCams, webrtc]);

  const handleStartBroadcast = useCallback(
    async ({
      source,
      quality,
      includeAudio,
      facingMode,
    }: {
      source: CaptureSource;
      quality: QualityPreset;
      includeAudio: boolean;
      facingMode?: 'environment' | 'user';
    }) => {
      const stream = await webrtc.acquireLocalMedia(source, quality, includeAudio, facingMode);
      if (!stream) return;

      pendingCastRef.current = { stream, quality };
      socket.startBroadcast();
    },
    [socket, webrtc]
  );

  const handleStartCast = useCallback(
    async ({
      targetPin,
      targetDeviceId,
      source,
      quality,
      includeAudio,
      facingMode,
    }: {
      targetPin?: string;
      targetDeviceId?: string;
      source: CaptureSource;
      quality: QualityPreset;
      includeAudio: boolean;
      facingMode?: 'environment' | 'user';
    }) => {
      const stream = await webrtc.acquireLocalMedia(source, quality, includeAudio, facingMode);
      if (!stream) return;

      pendingCastRef.current = { stream, quality };
      if (targetDeviceId) {
        socket.requestCastByDeviceId(targetDeviceId);
      } else if (targetPin) {
        socket.requestCastByPin(targetPin);
      }
    },
    [socket, webrtc]
  );

  const handleSwitchSource = useCallback(
    async ({
      source,
      quality,
      includeAudio,
      facingMode,
    }: {
      source: CaptureSource;
      quality: QualityPreset;
      includeAudio: boolean;
      facingMode?: 'environment' | 'user';
    }) => {
      await webrtc.switchLocalMedia(source, quality, includeAudio, facingMode);
    },
    [webrtc]
  );

  const handleWatchByPin = useCallback(
    (pinValue: string) => {
      const cleaned = pinValue.replace(/\D/g, '').slice(0, 6);
      if (cleaned.length < 6) return;
      socket.joinBroadcastByPin(cleaned);
    },
    [socket]
  );

  const handleWatchDevice = useCallback(
    (deviceId: string) => {
      socket.joinBroadcastByDeviceId(deviceId);
    },
    [socket]
  );

  const handleStartMyCamera = useCallback(
    (facing: 'user' | 'environment' = 'user') => {
      if (socket.activePeer?.role === 'receiver' && socket.activePeer.id) {
        void viewerCams.startMyCamera(socket.activePeer.id, facing, true);
        socket.dismissCamRequest();
      }
    },
    [socket, viewerCams]
  );

  const handleToggleMuteViewer = useCallback((viewerId: string) => {
    setMutedViewers((prev) => ({
      ...prev,
      [viewerId]: !prev[viewerId],
    }));
  }, []);

  const handleToggleMuteAllViewers = useCallback(() => {
    const allMuted =
      socket.viewers.length > 0 && socket.viewers.every((v) => Boolean(mutedViewers[v.clientId]));
    const next: Record<string, boolean> = {};
    for (const v of socket.viewers) {
      next[v.clientId] = !allMuted;
    }
    setMutedViewers(next);
  }, [mutedViewers, socket.viewers]);

  const handleStartLocalPreview = useCallback(async () => {
    const canShareScreen =
      typeof navigator !== 'undefined' &&
      typeof navigator.mediaDevices?.getDisplayMedia === 'function';
    const fallbackSource: CaptureSource = canShareScreen ? 'screen' : 'camera';
    await webrtc.acquireLocalMedia(fallbackSource, '1080p60', true);
    setActiveTab('mirror');
  }, [webrtc]);

  const handleSidebarConnectPin = useCallback((pinValue: string) => {
    setJoinPinParam(pinValue);
    setActiveTab('cast');
  }, []);

  const handleSidebarSelectDevice = useCallback(
    (deviceId: string) => {
      const found = socket.devices.find((d) => d.clientId === deviceId);
      if (found) {
        setJoinPinParam(found.pin);
      }
      setActiveTab('cast');
    },
    [socket.devices]
  );

  const handleAddCapture = useCallback((item: CaptureItem) => {
    setCaptures((prev) => [item, ...prev]);
  }, []);

  const handleDeleteCapture = useCallback((id: string) => {
    setCaptures((prev) => {
      const target = prev.find((c) => c.id === id);
      if (target) URL.revokeObjectURL(target.url);
      return prev.filter((c) => c.id !== id);
    });
  }, []);

  const activeError = socket.socketError || webrtc.mediaError || viewerCams.camError;
  const clearError = () => {
    socket.clearSocketError();
    webrtc.clearMediaError();
    viewerCams.clearCamError();
  };

  // On Mirror stage, show incoming remote stream if paired as receiver, or local preview stream if testing solo
  const mirrorDisplayStream =
    socket.activePeer?.role === 'receiver'
      ? webrtc.remoteStream
      : !socket.activePeer
        ? webrtc.localStream
        : null;

  const mirrorRelayFrame =
    socket.activePeer?.role === 'receiver' && !webrtc.remoteStream ? socket.relayFrame : null;

  const hasActiveMirrorContent = Boolean(mirrorDisplayStream || mirrorRelayFrame);
  const isViewerSession = socket.activePeer?.role === 'receiver';

  const invitedDevice = pendingInvitePin
    ? socket.devices.find((d) => d.pin === pendingInvitePin) || null
    : null;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Persistent audio playback for unmuted viewer microphones across all tabs */}
      {Object.entries(viewerCams.viewerCamStreams).map(([viewerId, stream]) => (
        <ViewerAudioSink
          key={viewerId}
          stream={stream}
          muted={Boolean(mutedViewers[viewerId])}
        />
      ))}

      <TopBar
        activeTab={isViewerSession ? 'mirror' : activeTab}
        onSelectTab={setActiveTab}
        isSessionActive={isSessionActive}
        onPrimaryAction={() => {
          if (isSessionActive) {
            handleEndSession();
          } else {
            setActiveTab('cast');
          }
        }}
        captureCount={captures.length}
        viewerCount={socket.viewers.length}
        viewerOnly={isViewerSession}
        peerName={socket.activePeer?.name ?? null}
      />

      <main className="mx-auto flex max-w-[1440px] flex-col gap-6 px-4 py-6 sm:px-6 lg:flex-row lg:items-start">
        {!isViewerSession && (
          <div
            className={
              activeTab !== 'mirror' || hasActiveMirrorContent
                ? 'order-2 lg:order-1'
                : 'order-1'
            }
          >
            <DeviceSidebar
              connected={socket.connected}
              pin={socket.pin}
              deviceName={deviceName}
              onChangeDeviceName={setDeviceName}
              devices={socket.devices}
              activePeerId={socket.activePeer?.id ?? null}
              inviteOrigin={inviteOrigin}
              onChangeInviteOrigin={setInviteOrigin}
              onConnectByPin={handleSidebarConnectPin}
              onWatchByPin={handleWatchByPin}
              onSelectDevice={handleSidebarSelectDevice}
              onWatchDevice={handleWatchDevice}
            />
          </div>
        )}

        <div
          className={`flex min-w-0 flex-1 flex-col gap-4 ${
            isViewerSession
              ? 'order-1 w-full'
              : activeTab !== 'mirror' || hasActiveMirrorContent
                ? 'order-1 lg:order-2'
                : 'order-2'
          }`}
        >
          {/* Quick 1-Tap Invite Action Banner when opened via ?join=PIN */}
          {pendingInvitePin && !socket.activePeer && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3.5 text-xs dark:border-blue-900/60 dark:bg-blue-950/40">
              <div className="min-w-0">
                <p className="font-semibold text-blue-950 dark:text-blue-100">
                  Invite Link for PIN {formatPin(pendingInvitePin)}
                </p>
                <p className="mt-0.5 text-blue-800 dark:text-blue-300">
                  {!socket.connected
                    ? 'Connecting to MyView signaling server...'
                    : invitedDevice
                      ? invitedDevice.isHosting
                        ? `${invitedDevice.deviceName} is live now.`
                        : `${invitedDevice.deviceName} is online. Tap Watch when they start broadcasting, or Cast your screen to them.`
                      : 'Device with that PIN is not online on this server URL yet.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={!socket.connected}
                  onClick={() => handleWatchByPin(pendingInvitePin)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
                >
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Watch Broadcast</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setJoinPinParam(pendingInvitePin);
                    setActiveTab('cast');
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-blue-300 bg-white px-3.5 py-2 text-xs font-semibold text-blue-900 hover:bg-blue-100 dark:border-blue-800 dark:bg-slate-900 dark:text-blue-200 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  <Cast className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Cast to This PIN</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPendingInvitePin('')}
                  aria-label="Dismiss invite banner"
                  className="rounded-lg p-1.5 text-blue-700 hover:bg-blue-100 dark:text-blue-300 dark:hover:bg-blue-900/50"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

          {activeError && (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
            >
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{activeError}</span>
              </div>
              <button
                type="button"
                onClick={clearError}
                aria-label="Dismiss error"
                className="rounded p-1 hover:bg-red-100 dark:hover:bg-red-900/50"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {(isViewerSession || activeTab === 'mirror') && (
            <MirrorStage
              pin={socket.pin}
              inviteOrigin={inviteOrigin}
              deviceName={deviceName}
              peerName={socket.activePeer?.name ?? null}
              viewers={socket.viewers}
              isViewer={isViewerSession}
              localCamStream={viewerCams.localCamStream}
              camFacingMode={viewerCams.camFacingMode}
              micMuted={viewerCams.micMuted}
              camRequestedBy={socket.camRequestedBy}
              onStartMyCamera={handleStartMyCamera}
              onToggleMyMic={viewerCams.toggleMyMic}
              onSwitchMyCamera={(facing) => void viewerCams.switchMyCamera(facing)}
              onStopMyCamera={() => viewerCams.stopMyCamera(true)}
              onDismissCamRequest={socket.dismissCamRequest}
              stream={mirrorDisplayStream}
              relayFrame={mirrorRelayFrame}
              transportMode={webrtc.transportMode}
              isLocalPreview={!socket.activePeer && Boolean(webrtc.localStream)}
              connectionState={webrtc.connectionState}
              streamStats={webrtc.streamStats}
              clientId={socket.clientId}
              strokes={socket.strokes}
              remoteLaser={socket.remoteLaser}
              onCommitStroke={socket.addStroke}
              onUndoStroke={socket.undoStroke}
              onClearStrokes={socket.clearStrokes}
              onLaserMove={socket.sendLaserPoint}
              onStartLocalPreview={handleStartLocalPreview}
              onGoToCast={() => setActiveTab('cast')}
              onEndSession={handleEndSession}
              onAddCapture={handleAddCapture}
              darkMode={darkMode}
              onToggleDarkMode={() => setDarkMode((d) => !d)}
            />
          )}

          {!isViewerSession && activeTab === 'cast' && (
            <CastController
              hostPin={socket.pin}
              inviteOrigin={inviteOrigin}
              devices={socket.devices}
              viewers={socket.viewers}
              initialTargetPin={joinPinParam}
              localStream={webrtc.localStream}
              isCastingToPeer={socket.activePeer?.role === 'sender'}
              peerName={socket.activePeer?.name ?? null}
              connectionState={webrtc.connectionState}
              transportMode={webrtc.transportMode}
              isRelaying={webrtc.isRelaying}
              onToggleRelay={() => {
                if (webrtc.isRelaying) {
                  webrtc.stopRelayLoop(true);
                } else {
                  webrtc.startRelayLoop();
                }
              }}
              streamStats={webrtc.streamStats}
              clientId={socket.clientId}
              strokes={socket.strokes}
              remoteLaser={socket.remoteLaser}
              onCommitStroke={socket.addStroke}
              onUndoStroke={socket.undoStroke}
              onClearStrokes={socket.clearStrokes}
              onLaserMove={socket.sendLaserPoint}
              onStartBroadcast={handleStartBroadcast}
              onStartCast={handleStartCast}
              onWatchPin={handleWatchByPin}
              onSwitchSource={handleSwitchSource}
              onKickViewer={socket.kickViewer}
              onStopCast={handleEndSession}
            />
          )}

          {!isViewerSession && activeTab === 'viewers' && (
            <ViewersGridView
              role={socket.activePeer ? socket.activePeer.role : 'idle'}
              clientId={socket.clientId}
              hostPin={socket.pin}
              peerName={socket.activePeer?.name ?? null}
              viewers={socket.viewers}
              viewerCamStreams={viewerCams.viewerCamStreams}
              viewerCamFrames={socket.viewerCamFrames}
              mutedViewers={mutedViewers}
              onToggleMuteViewer={handleToggleMuteViewer}
              onToggleMuteAllViewers={handleToggleMuteAllViewers}
              localCamStream={viewerCams.localCamStream}
              camFacingMode={viewerCams.camFacingMode}
              micMuted={viewerCams.micMuted}
              onStartMyCamera={handleStartMyCamera}
              onToggleMyMic={viewerCams.toggleMyMic}
              onSwitchMyCamera={(facing) => void viewerCams.switchMyCamera(facing)}
              onStopMyCamera={() => viewerCams.stopMyCamera(true)}
              onRequestViewerCam={socket.requestViewerCam}
              onKickViewer={socket.kickViewer}
              onGoToCast={() => setActiveTab('cast')}
              onGoToMirror={() => setActiveTab('mirror')}
            />
          )}

          {!isViewerSession && activeTab === 'whiteboard' && (
            <WhiteboardView
              clientId={socket.clientId}
              peerName={socket.activePeer?.name ?? null}
              strokes={socket.strokes}
              remoteLaser={socket.remoteLaser}
              onCommitStroke={socket.addStroke}
              onUndoStroke={socket.undoStroke}
              onClearStrokes={socket.clearStrokes}
              onLaserMove={socket.sendLaserPoint}
              onSaveToCaptures={handleAddCapture}
            />
          )}

          {!isViewerSession && activeTab === 'captures' && (
            <CapturesGallery
              captures={captures}
              onDeleteCapture={handleDeleteCapture}
              onGoToMirror={() => setActiveTab('mirror')}
            />
          )}
        </div>
      </main>
      <OfflineIndicator />
    </div>
  );
}
