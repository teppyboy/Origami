import { Copy, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';

interface TextSelectionProps {
  selectedText: string;
  onCopy: () => void;
  onClear: () => void;
}

export function TextSelection({ selectedText, onCopy, onClear }: TextSelectionProps) {
  if (!selectedText) return null;

  return (
    <Card className="fixed bottom-20 left-1/2 -translate-x-1/2 max-w-md shadow-lg p-3 bg-card/95 backdrop-blur-sm border">
      <div className="flex items-start gap-2">
        <p className="text-sm flex-1 line-clamp-3">
          {selectedText}
        </p>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon-sm" onClick={onCopy}>
            <Copy className="size-4" />
          </Button>
          <Button variant="ghost" size="icon-sm" onClick={onClear}>
            <X className="size-4" />
          </Button>
        </div>
      </div>
    </Card>
  );
}
