"use client";

import { ChevronsDown, ChevronsRight } from "lucide-react";
import { motion, useMotionValue, useReducedMotion, useSpring, useTransform } from "motion/react";
import { Fragment, type PointerEvent } from "react";
import { bonusSteps, links } from "@/lib/content";
import { TelegramIcon } from "./brand-icons";
import { RouletteDemo } from "./roulette-demo";
import { JungleScene } from "./jungle-scene";
import { PillButton } from "./ui";

const EASE = [0.22, 1, 0.36, 1] as const;

const rise = (delay: number) => ({
  initial: { opacity: 0, y: 22 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.9, delay, ease: EASE },
});

export function Hero() {
  const reduce = useReducedMotion();
  const mx = useMotionValue(0);
  const my = useMotionValue(0);
  const px = useSpring(mx, { stiffness: 60, damping: 18 });
  const py = useSpring(my, { stiffness: 60, damping: 18 });
  const wheelX = useTransform(px, (v) => v * -10);
  const wheelY = useTransform(py, (v) => v * -8);

  const onMove = (e: PointerEvent<HTMLElement>) => {
    if (reduce || e.pointerType !== "mouse") return;
    const r = e.currentTarget.getBoundingClientRect();
    mx.set(((e.clientX - r.left) / r.width - 0.5) * 2);
    my.set(((e.clientY - r.top) / r.height - 0.5) * 2);
  };

  return (
    <section
      id="top"
      onPointerMove={onMove}
      className="relative isolate overflow-hidden pt-[72px]"
      aria-labelledby="hero-title"
    >
      <JungleScene px={px} py={py} />

      <div className="mx-auto grid max-w-7xl items-center gap-6 px-5 pb-10 pt-6 sm:px-8 sm:pt-10 lg:min-h-[calc(100svh-72px-150px)] lg:grid-cols-[1.08fr_1fr] lg:grid-rows-[auto_auto] lg:content-center lg:gap-x-10 lg:gap-y-0 lg:px-10 lg:py-12 xl:px-12">
        {/* copy */}
        <div className="order-1 text-center lg:col-start-1 lg:row-start-1 lg:self-end lg:text-left">
          <h1
            id="hero-title"
            className="text-[28px] font-normal leading-[1.15] tracking-[-0.025em] text-white sm:text-[36px] lg:text-[42px] xl:text-[46px]"
          >
            {["Beyond the Ordinary.", "Explore the Game."].map((line, i) => (
              <span key={line} className="block overflow-hidden pb-[0.06em] sm:whitespace-nowrap">
                <motion.span
                  className={`block ${i === 0 ? "text-white" : "bg-gradient-to-r from-[#ffe7a1] to-[#e8b93a] bg-clip-text text-transparent"}`}
                  initial={reduce ? false : { y: "105%" }}
                  animate={{ y: 0 }}
                  transition={{ duration: 0.9, delay: 0.15 + i * 0.12, ease: EASE }}
                >
                  {line}
                </motion.span>
              </span>
            ))}
            <span className="sr-only"> — Casinova online casino and sports betting</span>
          </h1>

          <motion.p {...rise(0.55)} className="mx-auto mt-5 max-w-sm text-sm leading-relaxed text-muted lg:mx-0">
            Live tables, 3,000+ slots and sports — with a welcome package spread across your first five deposits.
          </motion.p>


        </div>

          <motion.div {...rise(0.65)} className="order-3 flex flex-col items-center gap-3 sm:flex-row sm:justify-center lg:col-start-1 lg:row-start-2 lg:mt-8 lg:self-start lg:justify-start">
            <PillButton href={links.site("hero")} className="w-full font-sans sm:w-auto">
              Explore games
            </PillButton>
            <a
              href="#bonus"
              className="button-gloss inline-flex h-[52px] w-full items-center justify-center gap-2 rounded-full border border-white/15 bg-white/[0.04] px-6 text-sm text-text backdrop-blur transition hover:border-[#229ed9]/60 hover:bg-[#229ed9]/10 sm:w-auto"
            >
              <TelegramIcon className="h-4 w-4 text-[#2aabee]" />
              Join Secure971 on Telegram
            </a>
          </motion.div>


        {/* wheel */}
        <motion.div
          className="relative order-2 lg:col-start-2 lg:row-span-2 lg:row-start-1"
          initial={{ opacity: 0, scale: 0.85, rotate: -12 }}
          animate={{ opacity: 1, scale: 1, rotate: 0 }}
          transition={{ duration: 1.3, delay: 0.1, ease: EASE }}
          style={{ x: wheelX, y: wheelY }}
        >
          <RouletteDemo />
        </motion.div>
      </div>

      {/* 3 steps */}
      <motion.ol
        initial="hidden"
        animate="show"
        variants={{ show: { transition: { staggerChildren: 0.12, delayChildren: 0.85 } } }}
        className="relative mx-auto grid max-w-6xl gap-3 px-5 pb-16 sm:px-8 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)] md:items-stretch md:gap-2 md:pb-20 lg:px-10"
      >
        {bonusSteps.map((s, i) => (
          <Fragment key={s.n}>
            <motion.li
              variants={{ hidden: { opacity: 0, y: 24 }, show: { opacity: 1, y: 0, transition: { duration: 0.7, ease: EASE } } }}
              className="group relative flex h-full items-center gap-5 overflow-hidden md:flex-col md:items-start md:gap-3 lg:flex-row lg:items-center lg:gap-5 card-premium rounded-3xl px-6 py-5 text-text transition duration-300 hover:-translate-y-1 hover:border-lime/50 md:px-5 lg:px-7"
            >
              <span className="relative text-[44px] font-medium leading-none text-white tabular-nums sm:text-5xl">
                {s.n}
              </span>
              <span className="relative text-[15px] uppercase leading-snug tracking-[0.04em] text-text">{s.label}</span>
            </motion.li>
            {i < bonusSteps.length - 1 && (
              <motion.li
                aria-hidden
                variants={{ hidden: { opacity: 0 }, show: { opacity: 1 } }}
                className="flex items-center justify-center text-lime"
              >
                <ChevronsDown className="h-5 w-5 md:hidden" />
                <ChevronsRight className="hidden h-6 w-6 md:block" />
              </motion.li>
            )}
          </Fragment>
        ))}
      </motion.ol>
    </section>
  );
}
