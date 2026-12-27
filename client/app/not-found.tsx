import Link from "next/link";
import { Home, Search, ArrowLeft } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";

/**
 * 404 page with a Salesforce-themed illustration and helpful navigation.
 * Static (no "use client") so it works in every rendering mode.
 */
export default function NotFound() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-4 py-16 text-center sm:py-24">
      {/* Animated cloud illustration — pure CSS, no JS needed */}
      <div className="relative mb-8 select-none" aria-hidden="true">
        {/* Floating clouds */}
        <div className="absolute -left-16 -top-6 h-8 w-16 rounded-full bg-sky-200/60 dark:bg-sky-800/30 animate-[sfc-404-float_6s_ease-in-out_infinite]" />
        <div className="absolute -right-10 top-0 h-6 w-12 rounded-full bg-sky-200/40 dark:bg-sky-800/20 animate-[sfc-404-float_8s_ease-in-out_1s_infinite]" />
        <div className="absolute -left-6 top-8 h-5 w-10 rounded-full bg-sky-200/30 dark:bg-sky-800/15 animate-[sfc-404-float_7s_ease-in-out_2s_infinite]" />

        {/* Main 404 with gradient */}
        <div className="relative">
          <span className="text-[8rem] font-black leading-none tracking-tighter sm:text-[10rem]" style={{
            background: "linear-gradient(135deg, var(--primary), #6366f1, #8b5cf6)",
            WebkitBackgroundClip: "text",
            backgroundClip: "text",
            color: "transparent",
            opacity: 0.15,
          }}>
            404
          </span>
          {/* Overlay icon — a disconnected Salesforce-style cloud */}
          <div className="absolute inset-0 flex items-center justify-center">
            <svg viewBox="0 0 120 80" className="h-20 w-28 sm:h-24 sm:w-32" fill="none" xmlns="http://www.w3.org/2000/svg">
              {/* Cloud body */}
              <path
                d="M30 60c-11 0-20-9-20-20s9-20 20-20c2.5-9.4 11-16 21-16 10.6 0 19.3 7.5 21.3 17.5C74.7 22.5 78 22 82 22c14.4 0 26 11.6 26 26s-11.6 26-26 26H30z"
                className="fill-sky-100 stroke-sky-300 dark:fill-sky-900/50 dark:stroke-sky-700"
                strokeWidth="2.5"
                strokeLinejoin="round"
              />
              {/* Question mark inside the cloud */}
              <text
                x="56"
                y="52"
                textAnchor="middle"
                className="fill-sky-500 dark:fill-sky-400"
                fontSize="30"
                fontWeight="800"
                fontFamily="var(--font-sans), system-ui, sans-serif"
              >
                ?
              </text>
            </svg>
          </div>
        </div>
      </div>

      <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
        Lost in the cloud
      </h1>
      <p className="mt-2 max-w-md text-sm text-muted-foreground sm:text-base">
        This page doesn&apos;t exist — it may have moved, or maybe there&apos;s a typo in the URL. Here are some places that do exist:
      </p>

      <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
        <Link href="/" className={buttonVariants({ size: "default" })}>
          <Home className="mr-1.5 h-4 w-4" />
          Home
        </Link>
        <Link href="/problems" className={buttonVariants({ variant: "outline", size: "default" })}>
          <Search className="mr-1.5 h-4 w-4" />
          Browse problems
        </Link>
      </div>

      {/* Quick links for the most common destinations */}
      <nav className="mt-10 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-sm text-muted-foreground" aria-label="Quick links">
        <Link href="/roadmap" className="transition-colors hover:text-foreground">Roadmap</Link>
        <span aria-hidden="true" className="text-border">·</span>
        <Link href="/leaderboard" className="transition-colors hover:text-foreground">Leaderboard</Link>
        <span aria-hidden="true" className="text-border">·</span>
        <Link href="/contests" className="transition-colors hover:text-foreground">Contests</Link>
        <span aria-hidden="true" className="text-border">·</span>
        <Link href="/blog" className="transition-colors hover:text-foreground">Blog</Link>
        <span aria-hidden="true" className="text-border">·</span>
        <Link href="/store" className="transition-colors hover:text-foreground">Store</Link>
      </nav>
    </div>
  );
}
