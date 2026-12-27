"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function CopyLinkButton({
  url,
  title,
  className,
  variant = "ghost",
  size = "sm",
  label = "Share",
}: {
  url?: string;
  title?: string;
  className?: string;
  variant?: "ghost" | "outline" | "secondary";
  size?: "sm" | "default" | "icon";
  label?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, []);

  const share = useCallback(async () => {
    const shareUrl = url ?? window.location.href;

    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ url: shareUrl, title: title ?? document.title });
        return;
      } catch {
        // User cancelled or share failed — fall through to clipboard.
      }
    }

    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API not available (rare); do nothing.
    }
  }, [url, title]);

  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      onClick={share}
      className={cn("gap-1.5", className)}
      aria-label={copied ? "Link copied" : "Copy link"}
    >
      {copied ? (
        <>
          <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
          <span className="text-emerald-600 dark:text-emerald-400">Copied!</span>
        </>
      ) : (
        <>
          <Share2 className="h-3.5 w-3.5" />
          {size !== "icon" && <span>{label}</span>}
        </>
      )}
    </Button>
  );
}
