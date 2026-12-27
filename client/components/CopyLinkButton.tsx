"use client";

import { useCallback, useState } from "react";
import { Check, Link as LinkIcon, Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * A button that copies the current page URL to the clipboard and shows
 * a brief "Copied!" confirmation. Falls back to the Web Share API on
 * devices that support it.
 */
export function CopyLinkButton({
  url,
  title,
  className,
  variant = "ghost",
  size = "sm",
  label = "Share",
}: {
  /** Explicit URL to share; defaults to `window.location.href`. */
  url?: string;
  /** Text shown in the native share sheet, if available. */
  title?: string;
  className?: string;
  variant?: "ghost" | "outline" | "secondary";
  size?: "sm" | "default" | "icon";
  label?: string;
}) {
  const [copied, setCopied] = useState(false);

  const share = useCallback(async () => {
    const shareUrl = url ?? window.location.href;

    // Prefer native share sheet on mobile / supporting browsers.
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
      setTimeout(() => setCopied(false), 2000);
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
