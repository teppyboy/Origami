import * as pdfjsLib from 'pdfjs-dist';
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

// Set up the worker using local bundled file
pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrc;

export async function loadPDFDocument(source: string | ArrayBuffer): Promise<pdfjsLib.PDFDocumentProxy> {
  const loadingTask = pdfjsLib.getDocument(source);
  return await loadingTask.promise;
}

export function renderPage(
  pdfDocument: pdfjsLib.PDFDocumentProxy,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  scale: number = 1.5
): { promise: Promise<void>; cancel: () => void } {
  let isCancelled = false;
  let renderTask: any = null;

  const promise = (async () => {
    const page = await pdfDocument.getPage(pageNumber);
    if (isCancelled) return;

    const viewport = page.getViewport({ scale });

    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('Could not get canvas context');
    }

    canvas.height = viewport.height;
    canvas.width = viewport.width;

    const renderContext = {
      canvasContext: context,
      viewport: viewport,
      canvas: canvas,
    };

    renderTask = page.render(renderContext);
    await renderTask.promise;
  })();

  return {
    promise,
    cancel: () => {
      isCancelled = true;
      if (renderTask) {
        renderTask.cancel();
      }
    }
  };
}

export async function getPageTextContent(
  pdfDocument: pdfjsLib.PDFDocumentProxy,
  pageNumber: number
): Promise<string> {
  const page = await pdfDocument.getPage(pageNumber);
  const textContent = await page.getTextContent();

  return textContent.items
    .map((item) => ('str' in item ? item.str : ''))
    .join(' ');
}

export async function renderTextLayer(
  pdfDocument: pdfjsLib.PDFDocumentProxy,
  pageNumber: number,
  textLayerDiv: HTMLDivElement,
  scale: number = 1.5
): Promise<void> {
  const page = await pdfDocument.getPage(pageNumber);
  const viewport = page.getViewport({ scale });
  const textContent = await page.getTextContent();

  // Clear existing text layer
  textLayerDiv.innerHTML = '';
  textLayerDiv.style.width = `${viewport.width}px`;
  textLayerDiv.style.height = `${viewport.height}px`;

  // Use PDF.js text layer rendering
  const { TextLayer } = await import('pdfjs-dist');

  const textLayer = new TextLayer({
    textContentSource: textContent,
    container: textLayerDiv,
    viewport: viewport,
  });

  await textLayer.render();
}

export function fileToArrayBuffer(file: File): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to read file as ArrayBuffer'));
      }
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(file);
  });
}
