import { useState, useEffect } from 'react';

const useTextSelection = () => {
  const [selectedText, setSelectedText] = useState('');

  const handleMouseUp = () => {
    const text = window.getSelection()?.toString();
    if (text) {
      setSelectedText(text);
    }
  };

  useEffect(() => {
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, []);

  return { selectedText };
};

export default useTextSelection;