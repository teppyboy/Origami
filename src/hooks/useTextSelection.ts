import { useState, useCallback, useEffect } from 'react';
import type { TextSelectionState } from '../types/pdf';

export function useTextSelection() {
  const [state, setState] = useState<TextSelectionState>({
    selectedText: '',
    isSelecting: false,
  });

  const handleSelectionChange = useCallback(() => {
    const selection = window.getSelection();
    if (selection && selection.toString().trim()) {
      setState({
        selectedText: selection.toString(),
        isSelecting: false,
      });
    }
  }, []);

  const handleMouseDown = useCallback(() => {
    setState((prev) => ({
      ...prev,
      isSelecting: true,
    }));
  }, []);

  const handleMouseUp = useCallback(() => {
    setState((prev) => ({
      ...prev,
      isSelecting: false,
    }));
    handleSelectionChange();
  }, [handleSelectionChange]);

  const clearSelection = useCallback(() => {
    setState({
      selectedText: '',
      isSelecting: false,
    });
    window.getSelection()?.removeAllRanges();
  }, []);

  const copySelectedText = useCallback(async () => {
    if (state.selectedText) {
      try {
        await navigator.clipboard.writeText(state.selectedText);
        return true;
      } catch (error) {
        console.error('Failed to copy text:', error);
        return false;
      }
    }
    return false;
  }, [state.selectedText]);

  useEffect(() => {
    document.addEventListener('selectionchange', handleSelectionChange);
    return () => {
      document.removeEventListener('selectionchange', handleSelectionChange);
    };
  }, [handleSelectionChange]);

  return {
    ...state,
    handleMouseDown,
    handleMouseUp,
    clearSelection,
    copySelectedText,
  };
}
