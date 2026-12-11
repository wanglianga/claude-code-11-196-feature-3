/**
 * /tables/ 独立表格页入口：与发布台内的安全表格工作区共用同一个控制器、
 * 同一份引擎与数据，并保留复现附件 tables/app.js 的元素契约
 * （#which / #change / #save / #status / #result / #receipt / window.fixtureState）。
 */
import './style.css';
import { mountTableWorkbench } from './core/tableWorkbench';

const root = document.getElementById('table-workbench');
if (root) {
  mountTableWorkbench(root);
}
