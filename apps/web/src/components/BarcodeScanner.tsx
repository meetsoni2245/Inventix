import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../lib/api';
import { getProductByBarcode } from '../services/api/products';
import { Modal } from './ui/Modal';
import type { Product } from '../types';

interface DetectedBarcode {
  rawValue: string;
}

interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<DetectedBarcode[]>;
}

interface BarcodeDetectorConstructor {
  new (options: { formats: string[] }): BarcodeDetectorLike;
}

declare global {
  interface Window {
    BarcodeDetector?: BarcodeDetectorConstructor;
  }
}

interface BarcodeScannerProps {
  organizationId: string | null;
  isOpen: boolean;
  onClose: () => void;
  onProductFound?: (product: Product) => void;
}

export function BarcodeScanner({ organizationId, isOpen, onClose, onProductFound }: BarcodeScannerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const closeRef = useRef(onClose);
  const foundRef = useRef(onProductFound);
  const [message, setMessage] = useState('Starting camera…');
  const [isScanning, setIsScanning] = useState(false);

  closeRef.current = onClose;
  foundRef.current = onProductFound;

  useEffect(() => {
    if (!isOpen) return;

    let active = true;
    let stream: MediaStream | undefined;
    let frame = 0;
    let detecting = false;
    let lastDetectionAt = 0;
    let completed = false;
    setMessage('Starting camera…');
    setIsScanning(false);

    const stop = () => {
      active = false;
      if (frame) cancelAnimationFrame(frame);
      stream?.getTracks().forEach((track) => track.stop());
      stream = undefined;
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
      const Detector = window.BarcodeDetector;
      if (!Detector) {
        setMessage('Barcode scanning is not supported by this browser. Use product search instead.');
        return;
      }

      let detector: BarcodeDetectorLike;
      try {
        detector = new Detector({
          formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code'],
        });
      } catch {
        setMessage('This device does not support the requested barcode formats. Use product search instead.');
        return;
      }

      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' } },
        });
      } catch (error) {
        if (!active) return;
        const name = error instanceof DOMException ? error.name : '';
        setMessage(name === 'NotAllowedError' || name === 'SecurityError'
          ? 'Camera permission was denied. Allow camera access or use product search.'
          : name === 'NotFoundError'
            ? 'No camera was found on this device. Use product search instead.'
            : 'Camera could not be started. Use product search instead.');
        return;
      }

      const video = videoRef.current;
      if (!active || !video) {
        stop();
        return;
      }
      video.srcObject = stream;
      try {
        await video.play();
      } catch {
        if (active) setMessage('Camera preview could not start. Use product search instead.');
        return;
      }
      setIsScanning(true);
      setMessage('Point the camera at a product barcode.');

      const scan = async (timestamp: number) => {
        if (!active || completed) return;
        frame = requestAnimationFrame(scan);
        if (detecting || timestamp - lastDetectionAt < 250 || !video.videoWidth) return;
        detecting = true;
        lastDetectionAt = timestamp;
        try {
          const results = await detector.detect(video);
          const value = results.find((result) => result.rawValue.trim())?.rawValue.trim();
          if (value && active && !completed) {
            completed = true;
            setMessage(`Barcode ${value} found. Looking up product…`);
            try {
              const product = await getProductByBarcode(organizationId, value);
              if (!active) return;
              foundRef.current?.(product);
              closeRef.current();
            } catch (error) {
              if (!active) return;
              setMessage(error instanceof ApiError && error.status === 404
                ? `No product matches barcode ${value}. Search by name or SKU.`
                : `Could not look up barcode ${value}. Search by name or SKU.`);
              completed = false;
            }
          }
        } catch {
          if (active) setMessage('The barcode could not be read. Reposition it or use product search.');
        } finally {
          detecting = false;
        }
      };
      frame = requestAnimationFrame(scan);
    };

    void run();
    return stop;
  }, [isOpen, organizationId]);

  if (!isOpen) return null;

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Barcode Scanner" maxWidth="md">
      <div className="barcode-scanner">
        <video ref={videoRef} muted playsInline aria-label="Barcode camera preview" />
        <p role="status">{message}</p>
        {isScanning && <p className="scanner-active-note">Camera is active while this scanner is open.</p>}
        <button type="button" onClick={onClose}>
          Close scanner
        </button>
      </div>
    </Modal>
  );
}
