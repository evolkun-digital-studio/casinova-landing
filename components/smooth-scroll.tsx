"use client";

import Lenis from "lenis";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

const NAV_OFFSET = -80;

/** Public-site smooth scrolling; admin panels use native scrolling. */
export function SmoothScroll() {
  const lenisRef = useRef<Lenis | null>(null);
  const pathname = usePathname();
  const isAdmin = pathname === "/admin" || pathname.startsWith("/admin/");

  useEffect(() => {
    if (isAdmin) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const lenis = new Lenis({
      lerp: 0.065, // ease desktop wheel and trackpad movement more gradually
      wheelMultiplier: 0.9,
      // Keep touch movement close to the finger, then ease the release.
      syncTouch: true,
      syncTouchLerp: 0.1,
      touchMultiplier: 1,
      allowNestedScroll: true,
      smoothWheel: true,
      anchors: { offset: NAV_OFFSET },
      autoRaf: true,
    });
    lenisRef.current = lenis;

    // arriving with a hash (e.g. /#games from the blog) → glide to it once the page has laid out
    if (window.location.hash) {
      const target = document.querySelector(window.location.hash);
      if (target) setTimeout(() => lenis.scrollTo(target as HTMLElement, { offset: NAV_OFFSET }), 120);
    }

    return () => {
      lenis.destroy();
      lenisRef.current = null;
    };
  }, [isAdmin]);

  // client-side route change (home ⇄ blog): start the new page at the top, or at its hash
  useEffect(() => {
    const lenis = lenisRef.current;
    if (!lenis) return;
    lenis.resize();
    const hash = window.location.hash;
    const target = hash ? document.querySelector(hash) : null;
    if (target) lenis.scrollTo(target as HTMLElement, { offset: NAV_OFFSET, immediate: true });
    else lenis.scrollTo(0, { immediate: true });
  }, [pathname]);

  return null;
}
