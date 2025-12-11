import React, { useEffect, useRef, useState } from 'react';
import { pdfjs } from 'react-pdf';

const PDFViewer = ({ pdfUrl }) => {
  const [numPages, setNumPages] = useState(null);
  const [pageNumber, setPageNumber] = useState(1);
  const pdfRef = useRef(null);

  useEffect(() => {
    const loadPdf = async () => {
      const loadingTask = pdfjs.getDocument(pdfUrl);
      loadingTask.promise.then(
        (pdf) => {
          setNumPages(pdf.numPages);
        },
        (reason) => {
          console.error('Error loading PDF: ', reason);
        }
      );
    };

    loadPdf();
  }, [pdfUrl]);

  const handleNextPage = () => {
    if (pageNumber < numPages) {
      setPageNumber(pageNumber + 1);
    }
  };

  const handlePrevPage = () => {
    if (pageNumber > 1) {
      setPageNumber(pageNumber - 1);
    }
  };

  return (
    <div>
      <div>
        <button onClick={handlePrevPage} disabled={pageNumber <= 1}>
          Previous
        </button>
        <button onClick={handleNextPage} disabled={pageNumber >= numPages}>
          Next
        </button>
      </div>
      <div ref={pdfRef}>
        <canvas id="pdf-canvas" />
      </div>
      <p>
        Page {pageNumber} of {numPages}
      </p>
    </div>
  );
};

export default PDFViewer;