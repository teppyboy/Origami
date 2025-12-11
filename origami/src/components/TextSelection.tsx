import React, { useEffect, useRef } from 'react';

const TextSelection: React.FC<{ pdfPageRef: React.RefObject<HTMLDivElement> }> = ({ pdfPageRef }) => {
  const selectionRef = useRef<Range | null>(null);

  const handleMouseUp = () => {
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0) {
      selectionRef.current = selection.getRangeAt(0);
    }
  };

  const handleCopy = () => {
    if (selectionRef.current) {
      const selectedText = selectionRef.current.toString();
      navigator.clipboard.writeText(selectedText).then(() => {
        alert('Text copied to clipboard!');
      });
    }
  };

  useEffect(() => {
    const pdfPageElement = pdfPageRef.current;
    if (pdfPageElement) {
      pdfPageElement.addEventListener('mouseup', handleMouseUp);
    }

    return () => {
      if (pdfPageElement) {
        pdfPageElement.removeEventListener('mouseup', handleMouseUp);
      }
    };
  }, [pdfPageRef]);

  return (
    <div>
      <button onClick={handleCopy}>Copy Selected Text</button>
    </div>
  );
};

export default TextSelection;