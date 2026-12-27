import assert from 'node:assert/strict';
import process from 'node:process';
import { test } from 'node:test';
import { windowStyles } from '../../../assets/scripts/presentation/xingai/windows/theme.ts';
import { equipmentWindow } from './connected-story.mjs';
import { until, withChrome } from './devtools.mjs';

const chrome =
  process.env.XINGAI_CHROME ??
  (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : 'google-chrome');

test('the warehouse reserves 16 pixels for the scrollbar only on overflow', async () => {
  await withChrome(chrome, async ({ evaluate }) => {
    const measure = await evaluate(`(() => {
      document.body.innerHTML = \`
        <section data-xingai-surface style="left:0;top:0">
          <section data-xingai-window-modal="party" data-xingai-party-mode="equipment"
            style="left:4px;top:38px;width:632px;height:402px">
            <div data-xingai-equipment-control="warehouse"
              style="position:absolute;left:6px;top:33px;width:315px;height:332px;
                     --warehouse-inset:2px;--warehouse-row:18px">
              <div data-xingai-warehouse-headings></div>
              <div data-xingai-warehouse-rows></div>
            </div>
          </section>
        </section>
      \`;
      const style = document.createElement('style');
      style.textContent = ${JSON.stringify(windowStyles)};
      document.head.append(style);
      const rows = document.querySelector('[data-xingai-warehouse-rows]');
      const row = '<div data-xingai-warehouse-row><button data-xingai-warehouse-slot>装备</button></div>';
      return [17, 18, 17].map(count => {
        rows.innerHTML = row.repeat(count);
        const button = rows.children[4].firstChild;
        const {x, y, width, height} = button.getBoundingClientRect();
        const hit = offset => document.elementFromPoint(x + offset, y + height / 2) === button;
        return { bounds: [x, y, width, height], hit309: hit(294), hit310: hit(295) };
      });
    })()`);
    const fullWidth = {
      bounds: [15, 166, 311, 18],
      hit309: true,
      hit310: true,
    };
    assert.deepEqual(measure, [
      fullWidth,
      { bounds: [15, 166, 295, 18], hit309: true, hit310: false },
      fullWidth,
    ]);
  });
});

test('trusted warehouse wheels expose the recorded full rows in both directions', async () => {
  await withChrome(chrome, async ({ evaluate, send }) => {
    await evaluate(`(() => {
      document.body.innerHTML = \`
        <canvas id="GameCanvas" style="position:absolute;inset:0;width:640px;height:480px"></canvas>
        <section data-xingai-surface style="left:0;top:0">
          <section data-xingai-window-modal="party" data-xingai-party-mode="equipment"
            style="left:4px;top:38px;width:632px;height:402px">
            <div data-xingai-equipment-person><select><option value="18">18</option></select></div>
            <div data-xingai-equipment-slot="1">护具 · —</div>
            <div data-xingai-equipment-control="warehouse"
              style="position:absolute;left:6px;top:33px;width:315px;height:332px;
                     --warehouse-inset:2px;--warehouse-row:18px">
              <div data-xingai-warehouse-headings></div>
              <div data-xingai-warehouse-rows></div>
            </div>
          </section>
        </section>
      \`;
      const style = document.createElement('style');
      style.textContent = ${JSON.stringify(windowStyles)};
      document.head.append(style);
      globalThis.xingaiEvidence = [{
        id: 'R_018', idle: { activeScene: 3 }, events: [], viewport: [640, 480],
      }];
      const rows = document.querySelector('[data-xingai-warehouse-rows]');
      rows.innerHTML = Array.from({length: 23}, (_, index) =>
        '<div data-xingai-warehouse-row><button data-xingai-warehouse-slot="'+index+'">装备</button></div>').join('');
      globalThis.trustedWheels = 0;
      rows.addEventListener('wheel', event => { if (event.isTrusted) trustedWheels++; });
    })()`);

    const observe = (action, details) =>
      evaluate(
        `(${equipmentWindow.toString()})(${JSON.stringify(action)}, ${JSON.stringify(details)})`,
      );
    const gear = {
      person: 18,
      item: 43,
      warehouseSlot: 22,
      equipmentSlot: 1,
      name: '装备',
    };
    assert.equal(await observe('equipment-equip', gear), undefined);
    for (const [top, direction, after, deltaY] of [
      [0, 1, 3, 54],
      [3, 1, 6, 50],
      [6, -1, 3, -50],
    ]) {
      const details = {
        person: 18,
        direction,
        top,
        rowCount: 23,
        visibleRows: 17,
      };
      const measured = await observe('equipment-scroll', details);
      assert.deepEqual(measured.equipment.bounds, [15, 94, 295, 310]);
      assert.deepEqual(measured.wheel, { top, deltaY });
      await send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: measured.point.x,
        y: measured.point.y,
        deltaX: 0,
        deltaY,
      });
      await until(
        () => observe('equipment-scroll', { ...details, top: after }),
        'warehouse wheel response',
      );
      if (after === 6) {
        const last = await observe('equipment-equip', gear);
        assert.deepEqual(last.warehouse, {
          top: 6,
          rowCount: 23,
          visibleRows: 17,
          scrollTop: 104,
          rowHeight: 18,
          clientHeight: 310,
        });
        assert.deepEqual(last.equipment.bounds, [15, 386, 295, 18]);
      } else {
        assert.equal(await observe('equipment-equip', gear), undefined);
      }
    }
    assert.equal(await evaluate('trustedWheels'), 3);
  });
});
