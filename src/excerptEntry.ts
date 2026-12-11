/**
 * 独立公开摘页入口（构建为 dist/excerpt.html）。
 * 按 ?id=<摘录编号> 从本机 localStorage 读取签出时保存的完整自包含文档并呈现；
 * 真正“场外使用”的文件是签出时下载/落盘的那份 .html（无脚本、无外部资源，
 * 可直接 file:// 打开），本入口只是同源浏览器内的核对通道。
 */
import { loadExcerptById } from './core/tableStore';

const id = new URLSearchParams(window.location.search).get('id') ?? '';
const record = id ? loadExcerptById(id) : null;

if (record) {
  // 记录里保存的就是完整 <!doctype html> 文档，原样写入即与下载文件同一份
  document.open();
  document.write(record.html);
  document.close();
} else {
  const mount = document.getElementById('excerpt-mount');
  if (mount) {
    mount.innerHTML = `
      <main style="max-width:640px;margin:64px auto;font:16px/1.7 system-ui,sans-serif;color:#263126">
        <h1>未找到公开摘页</h1>
        <p>摘页编号 <code>${id ? id.replace(/[<>&"]/g, '') : '（缺失）'}</code> 在本机浏览器存储中不存在。</p>
        <p>若这是场外文件，请直接打开签出时下载的 <code>.html</code> 摘页文件；或回到发布台重新签出。</p>
        <p><a href="./index.html">返回图书馆展签安全发布台</a></p>
      </main>`;
  }
}
