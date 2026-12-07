"use client";

import Image from "next/image";
import { animate, motion, useMotionValue, useReducedMotion, type AnimationPlaybackControls } from "motion/react";
import { useEffect, useRef, useState } from "react";

const ORDER = [0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10, 5, 24, 16, 33, 1, 20, 14, 31, 9, 22, 18, 29, 7, 28, 12, 35, 3, 26];

function randomPocket() {
  const values = new Uint32Array(1);
  // Rejection sampling avoids modulo bias across all 37 pockets.
  do { crypto.getRandomValues(values); } while (values[0] >= 4294967296 - (4294967296 % ORDER.length));
  return values[0] % ORDER.length;
}

export function RouletteDemo() {
  const reduce = useReducedMotion();
  const rotor = useMotionValue(0);
  const ball = useMotionValue(0);
  const [spinning, setSpinning] = useState(false);
  const [result, setResult] = useState<number | null>(null);
  const running = useRef(false);
  const controls = useRef<AnimationPlaybackControls[]>([]);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; controls.current.forEach((control) => control.stop()); };
  }, []);

  const spin = async () => {
    if (running.current) return;
    running.current = true;
    setSpinning(true);
    setResult(null);
    const index = randomPocket();
    const rotorEnd = rotor.get() + 360 * 5 + 110;
    const pocketAngle = rotorEnd + index * 360 / ORDER.length;
    const ballStart = ball.get();
    const ballEnd = pocketAngle - 360 * Math.ceil((pocketAngle - ballStart + 360 * 5) / 360);
    const duration = reduce ? 0 : 8;
    const rotorAnimation = animate(rotor, rotorEnd, { duration, ease: [0.12, 0.65, 0.18, 1] });
    const ballAnimation = animate(ball, ballEnd, { duration, ease: [0.12, 0.65, 0.18, 1] });
    controls.current = [rotorAnimation, ballAnimation];
    await Promise.all([rotorAnimation, ballAnimation]);
    if (!mounted.current) return;
    setResult(index);
    setSpinning(false);
    running.current = false;
  };

  const colour = result === null ? "" : result === 0 ? "green" : result % 2 ? "red" : "black";

  return (
    <div className="flex flex-col items-center">
      <div aria-hidden className="relative mx-auto aspect-square w-full max-w-[min(64vw,290px)] sm:max-w-[400px] lg:max-w-[520px] drop-shadow-[0_35px_35px_rgba(0,0,0,0.65)]">
        <Image src="/images/roulette-wood.png" alt="" fill sizes="(min-width:1024px) 520px, (min-width:640px) 400px, 290px" className="object-contain" priority />
        <motion.div className="absolute inset-0 will-change-transform [clip-path:circle(34%)]" style={{ rotate: rotor }}>
          <Image src="/images/roulette-wood.png" alt="" fill sizes="(min-width:1024px) 520px, (min-width:640px) 400px, 290px" className="object-contain" />
          <svg viewBox="0 0 440 440" className="absolute inset-0 h-full w-full">
            {ORDER.map((number, i) => {
              const angle = i * 360 / ORDER.length;
              return <g key={number} transform={`rotate(${angle} 220 220)`}>
                <rect x="213" y="79" width="14" height="16" rx="1" fill={number === 0 ? "#17653f" : i % 2 ? "#991c1c" : "#131514"} />
                <text x="220" y="90" textAnchor="middle" fill="#fff9e5" fontSize="8" fontWeight="600">{number}</text>
              </g>;
            })}
          </svg>
        </motion.div>
        <motion.div className="absolute inset-0 will-change-transform" style={{ rotate: ball }}>
          <motion.div className="absolute left-1/2 h-[2.5%] w-[2.5%] -translate-x-1/2 rounded-full bg-[#fff9e8] shadow-[inset_-2px_-3px_4px_rgba(77,57,31,0.55),0_2px_4px_rgba(0,0,0,0.7)]" initial={false} animate={{ top: spinning && !reduce ? ["20%", "15%", "20%"] : "20%" }} transition={{ duration: reduce ? 0 : 8, times: [0, 0.2, 1], ease: "easeInOut" }} />
        </motion.div>
      </div>
      <button type="button" onClick={spin} disabled={spinning} className="mt-3 rounded-full border border-[#c9a85e]/50 bg-[#0e1b12]/90 px-6 py-2 text-xs font-medium uppercase tracking-[0.12em] text-[#f5e6bc] transition hover:border-[#e8b93a] disabled:cursor-wait disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#e8b93a]">
        {spinning ? "Spinning..." : "Spin"}
      </button>
      <p className="mt-2 text-xs text-[#b7c4ae]">Free play · No real money.</p>
      <p aria-live="polite" className="mt-1 min-h-5 text-sm font-medium text-[#f5e6bc]">{result !== null ? `${ORDER[result]} ${colour}` : ""}</p>
    </div>
  );
}


