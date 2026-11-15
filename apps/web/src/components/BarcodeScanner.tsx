import { BarcodeFormat, DecodeHintType } from '@zxing/library';
import { BrowserMultiFormatReader } from '@zxing/browser';
import type { IScannerControls } from '@zxing/browser';
import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../lib/api';
import { getProductByBarcode } from '../services/api/products';
import { Modal } from './ui/Modal';
import type { Product } from '../types';

interface BarcodeScannerProps {
  organizationId: string | null;
  isOpen: boolean;
  onClose: () => void;
  onProductFound?: (product: Product) => void;
}

export function BarcodeScanner({ organizationId, isOpen, onClose, onProductFound }: BarcodeScannerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const controlsRef = useRef<IScannerControls | null>(null);
  const closeRef = useRef(onClose);
  const foundRef = useRef(onProductFound);
  const [message, setMessage] = useState('Starting camera…');
  const [isScanning, setIsScanning] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  closeRef.current = onClose;
  foundRef.current = onProductFound;

  useEffect(() => {
    if (!isOpen) return;

    let active = true;
    let completed = false;
    let controls: IScannerControls | null = null;
    setMessage('Starting camera…');
    setIsScanning(false);

    const stop = () => {
      active = false;
      controls?.stop();
      controlsRef.current?.stop();
      controls = null;
      controlsRef.current = null;
      const video = videoRef.current;
      if (video) {
        const stream = video.srcObject;
        if (stream instanceof MediaStream) stream.getTracks().forEach((track) => track.stop());
        video.pause();
        video.srcObject = null;
      }
    };

    const run = async () => {
      if (!organizationId) {
        setMessage('Select an organization before scanning. Use product search instead.');
        return;
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        setMessage('Camera access is not supported by this browser. Use product search instead.');
        return;
      }

      const hints = new Map<DecodeHintType, unknown>();
      hints.set(DecodeHintType.POSSIBLE_FORMATS, [
        BarcodeFormat.EAN_13,
        BarcodeFormat.EAN_8,
        BarcodeFormat.UPC_A,
        BarcodeFormat.UPC_E,
        BarcodeFormat.CODE_128,
        BarcodeFormat.CODE_39,
      ]);
      const reader = new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 250 });
      try {
        controls = await reader.decodeFromConstraints({ audio: false, video: { facingMode: { ideal: 'environment' } } }, videoRef.current ?? undefined, (result, error) => {
          if (!active || completed) return;
          if (result) {
            const value = result.getText().trim();
            if (!value) return;
            completed = true;
            setIsScanning(false);
            setMessage(`Barcode ${value} found. Looking up product…`);
            controls?.stop();
            void getProductByBarcode(organizationId, value).then((product) => {
              if (!active) return;
              foundRef.current?.(product);
              closeRef.current();
            }).catch((cause: unknown) => {
              if (!active) return;
              setMessage(cause instanceof ApiError && cause.status === 404
                ? `No product matches barcode ${value}. Search by name or SKU.`
                : `Could not look up barcode ${value}. Search by name or SKU.`);
              completed = false;
            });
          } else if (error && error.name !== 'NotFoundException' && error.name !== 'ChecksumException' && error.name !== 'FormatException') {
            completed = true;
            controls?.stop();
            setIsScanning(false);
            setMessage('The barcode could not be read. Reposition it or use product search.');
          }
        });
        if (!active) {
          controls.stop();
          return;
        }
        controlsRef.current = controls;
        setIsScanning(true);
        setMessage('Point the camera at an EAN, UPC, Code 128 or Code 39 barcode.');
      } catch (cause) {
        if (!active) return;
        const name = cause instanceof DOMException ? cause.name : '';
        setMessage(name === 'NotAllowedError' || name === 'SecurityError'
          ? 'Camera permission was denied. Allow camera access or use product search.'
          : name === 'NotFoundError' || name === 'DevicesNotFoundError'
            ? 'No camera was found on this device. Use product search instead.'
            : name === 'NotSupportedError'
              ? 'Camera scanning is not supported in this browser or page context. Use product search.'
              : 'Camera could not be started. Check camera permissions or use product search.');
      }
    };

    void run();
    return stop;
  }, [isOpen, organizationId, retryCount]);

  if (!isOpen) return null;

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Barcode Scanner" maxWidth="md">
      <div className="barcode-scanner">
        <video ref={videoRef} muted playsInline aria-label="Barcode camera preview" />
        <p role="status" aria-live="polite">{message}</p>
        {isScanning && <p className="scanner-active-note">Camera is active while this scanner is open.</p>}
        {!isScanning && organizationId && (
          <button type="button" onClick={() => setRetryCount((count) => count + 1)}>
            Try scanning again
          </button>
        )}
        <button type="button" onClick={onClose}>Close scanner</button>
      </div>
    </Modal>
  );
}
