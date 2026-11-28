"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ActionButton } from "@/components/Actions";

interface Tab { href: string; icon: string; label: string; also?: string[] }

/** 어르신 화면의 메뉴. also: 이 메뉴에 속한 다른 경로 (지금 어디에 있는지 표시하는 데 쓴다) */
const SENIOR: Tab[] = [
  { href: "/home", icon: "🏠", label: "처음" },
  { href: "/gaps", icon: "💰", label: "받을 돈", also: ["/upload"] },
  { href: "/claims", icon: "📄", label: "청구 내역", also: ["/claim"] },
  { href: "/family", icon: "👪", label: "가족" },
  { href: "/assistant", icon: "💬", label: "도우미" },
];
const FAMILY: Tab[] = [{ href: "/family", icon: "👪", label: "가족" }];

const under = (path: string, base: string) => path === base || path.startsWith(`${base}/`);

/** 아래 메뉴. 지금 있는 곳은 aria-current 와 굵은 글씨·윗줄로 함께 표시한다 (색만으로 알리지 않는다) */
export function Tabs({ seniorView }: { seniorView: boolean }) {
  const path = usePathname() ?? "";
  const tabs = seniorView ? SENIOR : FAMILY;
  return (
    <nav className="tabs" aria-label="주 메뉴">
      {tabs.map((t) => {
        const here = under(path, t.href) || (t.also ?? []).some((b) => under(path, b));
        return (
          <Link key={t.href} href={t.href} aria-current={here ? "page" : undefined}>
            <span aria-hidden>{t.icon}</span>
            {t.label}
          </Link>
        );
      })}
      <ActionButton path="/api/session" method="DELETE" goto="/" className="tab-btn"><span aria-hidden>🚪</span>나가기</ActionButton>
    </nav>
  );
}
