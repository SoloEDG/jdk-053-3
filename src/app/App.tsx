import { useState } from 'react';
import { Workspace } from './Workspace';
import { PhaseWorkspace } from '../features/phaseSR/PhaseWorkspace';

export function App() {
  // 本任务主交付为「亚像素错相超分台」，默认进入；旧焦点合成台保留可切换。
  const [view, setView] = useState<'phase' | 'focus'>('phase');
  if (view === 'focus') {
    return <Workspace onOpenPhase={() => setView('phase')} />;
  }
  return <PhaseWorkspace onOpenFocus={() => setView('focus')} />;
}
