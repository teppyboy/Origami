import React from 'react';

const Toolbar: React.FC<{ onZoomIn: () => void; onZoomOut: () => void; onDownload: () => void; }> = ({ onZoomIn, onZoomOut, onDownload }) => {
  return (
    <div className="toolbar">
      <button onClick={onZoomIn}>Zoom In</button>
      <button onClick={onZoomOut}>Zoom Out</button>
      <button onClick={onDownload}>Download PDF</button>
    </div>
  );
};

export default Toolbar;