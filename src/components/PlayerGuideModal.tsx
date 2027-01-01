/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Keyboard, X } from 'lucide-react';
import readmeMarkdown from '../../README.md?raw';
import { soundManager } from '../game/audio.ts';
import {
  QUICK_CONTROL_GROUPS,
  type QuickControlGroup,
} from './playerGuideControlsData.ts';

export interface PlayerGuideModalProps {
  isOpen: boolean;
  onClose: () => void;
}

type GuideModalTab = 'guide' | 'controls';

interface ListItemNode {
  text: string;
  subItems: string[];
}

type MarkdownBlock =
  | { type: 'h1'; id: string; text: string }
  | { type: 'h2'; id: string; text: string }
  | { type: 'h3'; id: string; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'blockquote'; text: string }
  | { type: 'hr' }
  | { type: 'list'; ordered: boolean; items: ListItemNode[] }
  | { type: 'table'; headers: string[]; rows: string[][] };

export interface GuideSectionLink {
  id: string;
  title: string;
  shortTitle: string;
}

function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, '')
    .replace(/\s/g, '-');
}

function deriveShortSectionTitle(title: string): string {
  const lower = title.toLowerCase();
  if (lower.startsWith('quick start')) return 'Quick Start';
  if (lower.startsWith('game modes')) return 'Game Modes';
  if (lower.startsWith('bluetooth smart trainer')) return 'Trainer & CP Curve';
  if (lower.startsWith('3d broadcast view')) return '3D View & Graphics';
  if (lower.startsWith('in-race tactics')) return 'Tactics & Physiology';
  if (lower.startsWith('controls')) return 'Controls & Keys';
  if (lower.startsWith('custom gpx')) return 'GPX, Tours & Roster DB';
  if (lower.startsWith('race history')) return 'History, FIT & Sync';
  return title;
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|')) return false;
  const cells = trimmed
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|');
  return cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell.trim()));
}

function parseTableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function parseReadmeMarkdown(raw: string): {
  blocks: MarkdownBlock[];
  sections: GuideSectionLink[];
} {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  const sections: GuideSectionLink[] = [];

  let i = 0;
  let skippingTocSection = false;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Headings
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2].trim();
      const id = slugifyHeading(text);

      if (level === 2 && text.toLowerCase() === 'table of contents') {
        skippingTocSection = true;
        i += 1;
        continue;
      }

      if (level === 2) {
        skippingTocSection = false;
        sections.push({
          id,
          title: text,
          shortTitle: deriveShortSectionTitle(text),
        });
      }

      if (!skippingTocSection) {
        blocks.push({
          type: level === 1 ? 'h1' : level === 2 ? 'h2' : 'h3',
          id,
          text,
        });
      }
      i += 1;
      continue;
    }

    if (skippingTocSection) {
      if (trimmed === '---') {
        skippingTocSection = false;
      }
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^---+$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'blockquote', text: quoteLines.join(' ') });
      continue;
    }

    // Markdown table
    if (
      trimmed.startsWith('|') &&
      i + 1 < lines.length &&
      isTableSeparatorLine(lines[i + 1])
    ) {
      const headers = parseTableCells(lines[i]);
      i += 2; // Skip header + separator
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(parseTableCells(lines[i]));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Lists (ordered or unordered, supporting indented sub-bullets)
    const unorderedMatch = /^- (.+)$/.exec(trimmed);
    const orderedMatch = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (unorderedMatch || orderedMatch) {
      const ordered = Boolean(orderedMatch);
      const items: ListItemNode[] = [];

      while (i < lines.length) {
        const curLine = lines[i];
        const curTrimmed = curLine.trim();
        if (!curTrimmed) break;

        // Indented sub-item (2+ leading spaces followed by "- ")
        const subMatch = /^ {2,}-\s+(.+)$/.exec(curLine);
        if (subMatch && items.length > 0) {
          items[items.length - 1].subItems.push(subMatch[1].trim());
          i += 1;
          continue;
        }

        const topMatch = ordered
          ? /^\d+\.\s+(.+)$/.exec(curTrimmed)
          : /^-\s+(.+)$/.exec(curTrimmed);
        if (topMatch) {
          items.push({ text: topMatch[1].trim(), subItems: [] });
          i += 1;
          continue;
        }

        break;
      }

      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    // Paragraph (join contiguous plain lines)
    const paraLines: string[] = [trimmed];
    i += 1;
    while (i < lines.length) {
      const next = lines[i].trim();
      if (
        !next ||
        /^#{1,3}\s+/.test(next) ||
        /^---+$/.test(next) ||
        next.startsWith('>') ||
        next.startsWith('|') ||
        /^-\s+/.test(next) ||
        /^\d+\.\s+/.test(next)
      ) {
        break;
      }
      paraLines.push(next);
      i += 1;
    }
    blocks.push({ type: 'paragraph', text: paraLines.join(' ') });
  }

  return { blocks, sections };
}

function renderInlineMarkdown(
  text: string,
  onAnchorClick: (slug: string) => void
): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRegex =
    /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\(#[^)]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      const inner = token.slice(2, -2);
      nodes.push(
        <strong key={`b-${keyIdx++}`} className="font-semibold text-white">
          {renderInlineMarkdown(inner, onAnchorClick)}
        </strong>
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      const inner = token.slice(1, -1);
      nodes.push(
        <em key={`i-${keyIdx++}`} className="italic text-slate-200">
          {inner}
        </em>
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      const code = token.slice(1, -1);
      nodes.push(
        <code
          key={`c-${keyIdx++}`}
          className="font-mono text-[12px] px-1.5 py-0.5 bg-[#0B101A] border border-[#2C3B59] text-[#00E5FF] tabular-nums"
        >
          {code}
        </code>
      );
    } else if (token.startsWith('[')) {
      const linkMatch = /^\[([^\]]+)\]\(#([^)]+)\)$/.exec(token);
      if (linkMatch) {
        const label = linkMatch[1];
        const targetId = linkMatch[2];
        nodes.push(
          <button
            key={`a-${keyIdx++}`}
            type="button"
            onClick={() => onAnchorClick(targetId)}
            className="text-[#00E5FF] hover:text-[#FFD700] underline underline-offset-2 cursor-pointer transition-colors"
          >
            {label}
          </button>
        );
      } else {
        nodes.push(token);
      }
    }

    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

const ACCENT_HEADER_CLASSES: Record<QuickControlGroup['accent'], string> = {
  gold: 'border-t-[#FFD700] text-[#FFD700]',
  cyan: 'border-t-[#00E5FF] text-[#00E5FF]',
  emerald: 'border-t-emerald-400 text-emerald-300',
  purple: 'border-t-[#A855F7] text-[#D8B4FE]',
  slate: 'border-t-slate-400 text-slate-200',
};

const QuickControlsCard: React.FC<{ group: QuickControlGroup }> = ({ group }) => {
  const accentClass = ACCENT_HEADER_CLASSES[group.accent];
  return (
    <section
      aria-labelledby={`qc-heading-${group.id}`}
      className={`bg-[#161E2E] border border-[#2C3B59] border-t-2 ${accentClass} flex flex-col`}
    >
      <div className="px-3.5 py-2.5 bg-[#1A2234] border-b border-[#2C3B59] flex items-baseline justify-between gap-2">
        <h3
          id={`qc-heading-${group.id}`}
          className="font-pixel text-[11px] sm:text-xs tracking-wide whitespace-nowrap"
        >
          {group.title.toUpperCase()}
        </h3>
        {group.contextHint && (
          <span className="font-mono text-[10px] sm:text-[11px] text-slate-400 text-right truncate">
            {group.contextHint}
          </span>
        )}
      </div>

      <table className="w-full text-left border-collapse font-mono text-xs tabular-nums">
        <tbody className="divide-y divide-[#2C3B59]/55">
          {group.rows.map((row, idx) => (
            <tr key={`${group.id}-${idx}`} className="hover:bg-[#1D273B]/70 transition-colors">
              <td className="px-3 py-2 align-top whitespace-nowrap w-[1%] pr-2">
                <div className="inline-flex items-center gap-1 flex-nowrap">
                  {row.keys.map((keyLabel, kIdx) => (
                    <React.Fragment key={keyLabel}>
                      {kIdx > 0 && (
                        <span className="text-slate-500 text-[10px]">
                          {(row.joiner ?? ' + ').trim()}
                        </span>
                      )}
                      <kbd className="inline-block px-1.5 py-0.5 bg-[#0B101A] border border-[#3A4D73] text-[#00E5FF] font-mono text-[11px] font-semibold leading-tight shadow-[0_1px_0_#070B14]">
                        {keyLabel}
                      </kbd>
                    </React.Fragment>
                  ))}
                </div>
              </td>
              <td className="px-3 py-2 align-top text-slate-100 leading-snug">
                <div className="font-semibold">{row.action}</div>
                {row.note && (
                  <div className="text-[11px] text-slate-400 mt-0.5">{row.note}</div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
};

export const PlayerGuideModal: React.FC<PlayerGuideModalProps> = ({
  isOpen,
  onClose,
}) => {
  const parsed = useMemo(() => parseReadmeMarkdown(readmeMarkdown), []);
  const [activeTab, setActiveTab] = useState<GuideModalTab>('guide');
  const [activeSectionId, setActiveSectionId] = useState<string>(
    () => parsed.sections[0]?.id || ''
  );
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const controlsScrollRef = useRef<HTMLDivElement | null>(null);
  const sectionRefs = useRef<Record<string, HTMLElement | null>>({});

  // Reset tab, active section, and scroll position whenever opened
  useEffect(() => {
    if (!isOpen) return;
    setActiveTab('guide');
    setActiveSectionId(parsed.sections[0]?.id || '');
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
    if (controlsScrollRef.current) {
      controlsScrollRef.current.scrollTop = 0;
    }
  }, [isOpen, parsed.sections]);

  // Close on Escape key
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Escape') {
        e.preventDefault();
        soundManager.playClick();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const handleTabChange = useCallback((nextTab: GuideModalTab) => {
    setActiveTab((prev) => {
      if (prev === nextTab) return prev;
      soundManager.playClick();
      return nextTab;
    });
    if (nextTab === 'guide' && scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
    if (nextTab === 'controls' && controlsScrollRef.current) {
      controlsScrollRef.current.scrollTop = 0;
    }
  }, []);

  const handleTabKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const next: GuideModalTab = activeTab === 'guide' ? 'controls' : 'guide';
        handleTabChange(next);
      }
    },
    [activeTab, handleTabChange]
  );

  const scrollToSection = useCallback((sectionId: string) => {
    const container = scrollContainerRef.current;
    const targetEl = sectionRefs.current[sectionId];
    if (!container || !targetEl) return;

    soundManager.playClick();
    setActiveSectionId(sectionId);

    const containerRect = container.getBoundingClientRect();
    const targetRect = targetEl.getBoundingClientRect();
    const targetTop = targetRect.top - containerRect.top + container.scrollTop - 16;

    container.scrollTo({
      top: Math.max(0, targetTop),
      behavior: 'smooth',
    });
  }, []);

  const handleReaderScroll = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container || parsed.sections.length === 0) return;

    const containerTop = container.getBoundingClientRect().top;
    let currentId = parsed.sections[0].id;

    for (const sec of parsed.sections) {
      const el = sectionRefs.current[sec.id];
      if (!el) continue;
      const offsetFromTop = el.getBoundingClientRect().top - containerTop;
      if (offsetFromTop <= 88) {
        currentId = sec.id;
      } else {
        break;
      }
    }

    setActiveSectionId((prev) => (prev === currentId ? prev : currentId));
  }, [parsed.sections]);

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="player-guide-modal-title"
      data-testid="player-guide-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          soundManager.playClick();
          onClose();
        }
      }}
      className="fixed inset-0 z-[60] bg-[#070B14]/88 backdrop-blur-xs flex items-center justify-center p-2.5 sm:p-5"
    >
      <div className="w-full max-w-5xl h-[88vh] max-h-[820px] bg-[#121824] border-3 border-[#2C3B59] shadow-[6px_6px_0px_#070B14] flex flex-col overflow-hidden">
        <div className="racing-stripe-bar shrink-0" />

        {/* Header */}
        <div className="px-4 sm:px-5 py-3 bg-[#1A2234] border-b-2 border-[#2C3B59] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <BookOpen className="w-4 h-4 text-[#FFD700] shrink-0" aria-hidden="true" />
            <h2
              id="player-guide-modal-title"
              className="font-pixel text-sm sm:text-base text-[#FFD700] truncate"
            >
              HOW TO PLAY
            </h2>
          </div>

          <div className="flex items-center gap-2.5 ml-auto">
            {/* Segmented Tab Switcher */}
            <div
              role="tablist"
              aria-label="How to Play views"
              className="inline-flex bg-[#0B101A] border-2 border-[#2C3B59] p-0.5 shrink-0"
            >
              <button
                type="button"
                role="tab"
                id="player-guide-tab-guide"
                data-testid="player-guide-tab-guide"
                aria-selected={activeTab === 'guide'}
                aria-controls="player-guide-panel-guide"
                tabIndex={activeTab === 'guide' ? 0 : -1}
                onClick={() => handleTabChange('guide')}
                onKeyDown={handleTabKeyDown}
                className={`px-2.5 sm:px-3 py-1 font-mono text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-[#FFD700] ${
                  activeTab === 'guide'
                    ? 'bg-[#FFD700] text-[#121824]'
                    : 'text-slate-300 hover:text-white hover:bg-[#1A2234]'
                }`}
              >
                <BookOpen className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Full Guide</span>
              </button>
              <button
                type="button"
                role="tab"
                id="player-guide-tab-controls"
                data-testid="player-guide-tab-controls"
                aria-selected={activeTab === 'controls'}
                aria-controls="player-guide-panel-controls"
                tabIndex={activeTab === 'controls' ? 0 : -1}
                onClick={() => handleTabChange('controls')}
                onKeyDown={handleTabKeyDown}
                className={`px-2.5 sm:px-3 py-1 font-mono text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-[#FFD700] ${
                  activeTab === 'controls'
                    ? 'bg-[#FFD700] text-[#121824]'
                    : 'text-slate-300 hover:text-white hover:bg-[#1A2234]'
                }`}
              >
                <Keyboard className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Quick Controls</span>
              </button>
            </div>

            <button
              type="button"
              data-testid="player-guide-close-btn"
              onClick={() => {
                soundManager.playClick();
                onClose();
              }}
              className="px-3 py-1.5 bg-[#121824] hover:bg-[#222D44] border-2 border-[#2C3B59] hover:border-[#FFD700] text-slate-200 hover:text-white font-mono text-xs flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#FFD700]"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Close</span>
            </button>
          </div>
        </div>

        {/* Full Guide Panel */}
        {activeTab === 'guide' && (
          <div
            id="player-guide-panel-guide"
            role="tabpanel"
            aria-labelledby="player-guide-tab-guide"
            className="flex-1 min-h-0 flex flex-col"
          >
            {/* Mobile horizontal section jump bar */}
            <nav
              aria-label="Guide Sections"
              className="md:hidden px-3 py-2 bg-[#161E2E] border-b border-[#2C3B59] flex items-center gap-1.5 overflow-x-auto shrink-0"
            >
              {parsed.sections.map((sec, idx) => {
                const isActive = activeSectionId === sec.id;
                return (
                  <button
                    key={sec.id}
                    type="button"
                    onClick={() => scrollToSection(sec.id)}
                    className={`px-2.5 py-1.5 font-mono text-xs border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      isActive
                        ? 'bg-[#FFD700] text-[#121824] border-[#FFE97F] font-semibold'
                        : 'bg-[#121824] text-slate-300 border-[#2C3B59] hover:text-white hover:border-[#00E5FF]'
                    }`}
                  >
                    {String(idx + 1).padStart(2, '0')}. {sec.shortTitle}
                  </button>
                );
              })}
            </nav>

            {/* Body: Left Jump-to-Section Rail + Scrollable Reader */}
            <div className="flex-1 min-h-0 flex">
              {/* Desktop Section Sidebar */}
              <aside
                aria-label="Guide Sections"
                className="hidden md:flex flex-col w-60 shrink-0 bg-[#151C2B] border-r-2 border-[#2C3B59] p-3.5 overflow-y-auto"
              >
                <div className="font-mono text-[11px] text-slate-400 tracking-wide mb-2.5 px-2">
                  Jump to Section
                </div>
                <div className="flex flex-col gap-1">
                  {parsed.sections.map((sec, idx) => {
                    const isActive = activeSectionId === sec.id;
                    return (
                      <button
                        key={sec.id}
                        type="button"
                        data-testid={`guide-nav-${sec.id}`}
                        onClick={() => scrollToSection(sec.id)}
                        className={`w-full text-left px-2.5 py-2 font-mono text-xs transition-colors cursor-pointer flex items-baseline gap-2 border focus-visible:outline-2 focus-visible:outline-[#FFD700] ${
                          isActive
                            ? 'bg-[#1F2B42] text-[#FFD700] border-[#FFD700]/65 font-semibold'
                            : 'bg-transparent text-slate-300 border-transparent hover:bg-[#1A2234] hover:text-white'
                        }`}
                      >
                        <span
                          className={`tabular-nums text-[11px] shrink-0 ${
                            isActive ? 'text-[#FFD700]' : 'text-slate-500'
                          }`}
                        >
                          {String(idx + 1).padStart(2, '0')}
                        </span>
                        <span className="truncate">{sec.shortTitle}</span>
                      </button>
                    );
                  })}
                </div>
              </aside>

              {/* Main Scrollable Reader Pane */}
              <div
                ref={scrollContainerRef}
                onScroll={handleReaderScroll}
                data-testid="player-guide-content"
                className="flex-1 min-w-0 overflow-y-auto px-5 sm:px-8 py-6 select-text"
              >
                <article className="max-w-[72ch] mx-auto space-y-4 text-slate-200 text-[14px] sm:text-[15px] leading-relaxed">
                  {parsed.blocks.map((block, idx) => {
                    switch (block.type) {
                      case 'h1':
                        return (
                          <h1
                            key={idx}
                            className="font-pixel text-lg sm:text-xl text-[#FFD700] tracking-wide pb-2 border-b border-[#2C3B59]"
                          >
                            {renderInlineMarkdown(block.text, scrollToSection)}
                          </h1>
                        );

                      case 'h2':
                        return (
                          <h2
                            key={idx}
                            ref={(el) => {
                              sectionRefs.current[block.id] = el;
                            }}
                            id={`guide-sec-${block.id}`}
                            className="font-pixel text-sm sm:text-base text-[#FFD700] pt-4 pb-1.5 border-b border-[#2C3B59]/80 scroll-mt-4"
                          >
                            {renderInlineMarkdown(block.text, scrollToSection)}
                          </h2>
                        );

                      case 'h3':
                        return (
                          <h3
                            key={idx}
                            className="font-semibold text-[15px] sm:text-base text-[#00E5FF] pt-2"
                          >
                            {renderInlineMarkdown(block.text, scrollToSection)}
                          </h3>
                        );

                      case 'paragraph':
                        return (
                          <p key={idx} className="text-slate-200">
                            {renderInlineMarkdown(block.text, scrollToSection)}
                          </p>
                        );

                      case 'blockquote':
                        return (
                          <div
                            key={idx}
                            className="bg-[#1A2234] border border-[#2C3B59] px-4 py-3 text-[13px] sm:text-[14px] text-slate-200 leading-relaxed"
                          >
                            {renderInlineMarkdown(block.text, scrollToSection)}
                          </div>
                        );

                      case 'hr':
                        return (
                          <hr
                            key={idx}
                            className="border-0 border-t border-[#2C3B59]/70 my-6"
                          />
                        );

                      case 'list': {
                        const ListTag = block.ordered ? 'ol' : 'ul';
                        return (
                          <ListTag
                            key={idx}
                            className={`space-y-2 pl-5 ${
                              block.ordered ? 'list-decimal' : 'list-disc'
                            } marker:text-[#FFD700]`}
                          >
                            {block.items.map((item, itemIdx) => (
                              <li key={itemIdx} className="text-slate-200 pl-1">
                                <div>
                                  {renderInlineMarkdown(item.text, scrollToSection)}
                                </div>
                                {item.subItems.length > 0 && (
                                  <ul className="mt-1.5 space-y-1.5 pl-5 list-disc marker:text-[#00E5FF]">
                                    {item.subItems.map((sub, subIdx) => (
                                      <li key={subIdx} className="text-slate-300">
                                        {renderInlineMarkdown(sub, scrollToSection)}
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </li>
                            ))}
                          </ListTag>
                        );
                      }

                      case 'table':
                        return (
                          <div
                            key={idx}
                            className="overflow-x-auto border border-[#2C3B59] bg-[#161E2E]"
                          >
                            <table className="w-full text-left border-collapse font-mono text-xs sm:text-[13px] tabular-nums">
                              <thead>
                                <tr className="bg-[#1A2234] border-b border-[#2C3B59] text-[#FFD700]">
                                  {block.headers.map((header, hIdx) => (
                                    <th
                                      key={hIdx}
                                      className="px-3 py-2 font-semibold whitespace-nowrap"
                                    >
                                      {header}
                                    </th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[#2C3B59]/60">
                                {block.rows.map((row, rIdx) => (
                                  <tr
                                    key={rIdx}
                                    className="hover:bg-[#1D273B]/70 transition-colors"
                                  >
                                    {row.map((cell, cIdx) => (
                                      <td
                                        key={cIdx}
                                        className={`px-3 py-2 align-top ${
                                          cIdx === 0
                                            ? 'text-slate-300 font-semibold whitespace-nowrap'
                                            : cIdx === 1
                                            ? 'whitespace-nowrap'
                                            : 'text-slate-200'
                                        }`}
                                      >
                                        {renderInlineMarkdown(cell, scrollToSection)}
                                      </td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        );
                    }
                  })}
                </article>
              </div>
            </div>
          </div>
        )}

        {/* Quick Controls Panel */}
        {activeTab === 'controls' && (
          <div
            ref={controlsScrollRef}
            id="player-guide-panel-controls"
            role="tabpanel"
            aria-labelledby="player-guide-tab-controls"
            data-testid="player-guide-quick-controls"
            className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 py-5 select-text"
          >
            <div className="max-w-4xl mx-auto space-y-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2 pb-2 border-b border-[#2C3B59]">
                <p className="font-mono text-xs sm:text-[13px] text-slate-300">
                  Live keyboard reference grouped by riding mode. Press{' '}
                  <kbd className="inline-block px-1.5 py-0.5 bg-[#0B101A] border border-[#3A4D73] text-[#00E5FF] font-mono text-[11px] font-semibold">
                    Esc
                  </kbd>{' '}
                  anytime to return to the race.
                </p>
                <span className="font-mono text-[11px] text-slate-400">
                  Drag elevation bar to resize · double-click to reset
                </span>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5 items-start">
                {QUICK_CONTROL_GROUPS.map((group) => (
                  <QuickControlsCard key={group.id} group={group} />
                ))}
              </div>
            </div>
          </div>
        )}

        <div className="racing-stripe-bar shrink-0" />
      </div>
    </div>
  );
};
