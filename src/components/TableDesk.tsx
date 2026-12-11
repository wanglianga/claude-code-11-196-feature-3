import { useEffect, useRef } from 'react';
import { mountTableWorkbench } from '../core/tableWorkbench';

/**
 * 发布台中的“安全表格”工作区。控制器以命令式方式渲染全部表格 UI
 * （与 App 中三个视图的 ref + replaceChildren 风格一致），
 * React 只提供挂载容器；控制器在挂载后建立 window.__tableDesk 出口。
 */
export default function TableDesk() {
  const mountRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = mountRef.current;
    if (!el) return;
    const handle = mountTableWorkbench(el);
    return () => handle.destroy();
  }, []);

  return <div ref={mountRef} className="table-desk-mount" />;
}
