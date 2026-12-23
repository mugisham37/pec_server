export type TimelineItem = { id: string; kind: 'message' | 'payment' | 'document' | 'signature' | 'work' | 'audit'; at: Date; title: string; detail?: string };

export const newestFirst = (items: TimelineItem[]) => [...items].sort((a, b) => b.at.getTime() - a.at.getTime());
