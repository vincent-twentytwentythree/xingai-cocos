import type { CampaignWindowData } from '../../../application/xingai/session/campaign';
import type { ContentSource } from '../../../application/xingai/content';
import type {
  PartyCommand,
  PartySelection,
} from '../../../application/xingai/session/session';
import type { EexItem } from '../../../core/xingai/eex/handlers/party';
import { IMAGE_BASE } from '../../../core/xingai/state/memory/layout';
import {
  equipmentDialogRect,
  equipmentLayout,
  type WindowRect,
} from './layout';

const titles = {
  equipment: '裝備',
  roster: '武將一覽',
  inventory: '持有道具一覽',
} as const;

export type PartyWindow = keyof typeof titles;
export type SubmitParty = (
  selection: PartySelection,
  command: PartyCommand,
) => PartySelection | undefined;

const columns = [
  ['id', '武將名'],
  ['classId', '部隊屬性'],
  ['level', 'Lv'],
  ['exp', 'Exp'],
  ['hp', 'HP'],
  ['mp', 'MP'],
  ['attack', '攻擊'],
  ['defense', '防禦'],
  ['spirit', '精神'],
  ['agility', '爆發'],
  ['morale', '士氣'],
] as const;

const gear = ['武器', '防具', '輔具'];
const equipmentGear = ['武器', '护具', '辅助'];
const equipmentStats = [
  'HP',
  'MP',
  '攻击',
  '防御',
  '精神',
  '爆发',
  '士气',
  '移动',
];

interface EquipmentItem extends EexItem {
  readonly equip_type_name?: string;
  readonly effect?: number | null;
  readonly effect_name?: string | null;
}

interface EquipmentAssets {
  readonly content: ContentSource;
  readonly signal: AbortSignal;
  texture(key: string, nodes: readonly HTMLElement[]): void;
}

function place(node: HTMLElement, rect: WindowRect) {
  Object.assign(node.style, {
    position: 'absolute',
    left: `${rect.x}px`,
    top: `${rect.y}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
  });
}

function effectValue(item: EquipmentItem, formats: Uint8Array) {
  const index = (item.effect ?? 0) - 0x1a;
  const value = (item.treasure ? item.special_value : item.value) ?? 0;
  switch (formats[index]) {
    case 0:
      return '--';
    case 1:
      return value === 0xff ? 'ALL' : value ? `+${value}` : '--';
    case 2:
      return value ? `+${value}%` : '--';
    case 3:
      return `-${value}%`;
    case 4:
      return `${value}%`;
    case 5:
      return String(value);
    case 6:
      return `${value}次`;
    default:
      return index >= 0 && index < formats.length ? String(value) : '--';
  }
}

function itemBonus(item: EquipmentItem, level: number) {
  return (item.value ?? 0) + (item.growth ?? 0) * ((level - 1) & 0xff);
}

function specialEffect(item: EquipmentItem, formats: Uint8Array) {
  if (!item.treasure && item.category_code < 2) return '无';
  const value = effectValue(item, formats);
  return [item.effect_name, value === '--' ? '' : value]
    .filter(Boolean)
    .join(' ');
}

function button(text: string, action: () => void) {
  const control = document.createElement('button');
  control.type = 'button';
  control.textContent = text;
  control.onclick = action;
  return control;
}

function table(headings: readonly (string | HTMLButtonElement)[]) {
  const wrapper = document.createElement('div');
  wrapper.dataset.xingaiPartyList = '';
  const element = document.createElement('table');
  const header = element.createTHead().insertRow();
  for (const heading of headings) {
    const cell = document.createElement('th');
    cell.scope = 'col';
    cell.append(heading);
    header.append(cell);
  }
  wrapper.append(element);
  return { wrapper, body: element.createTBody() };
}

function addRow(
  body: HTMLTableSectionElement,
  cells: readonly (string | number | HTMLButtonElement)[],
) {
  const row = body.insertRow();
  for (const value of cells)
    row.insertCell().append(typeof value === 'number' ? String(value) : value);
  return row;
}

function gearLevel(level: number) {
  return level === 255 ? '—' : String(level);
}

export function createPartyWindow(
  mode: PartyWindow,
  initial: PartySelection,
  submit: SubmitParty,
  data: Pick<
    CampaignWindowData,
    'itemName' | 'sortiePerson' | 'equipmentDetail' | 'portrait'
  >,
  close: () => void,
  assets?: EquipmentAssets,
): HTMLElement {
  let selection = initial;
  const modal = document.createElement('section');
  modal.dataset.xingaiWindowModal = 'party';
  modal.dataset.xingaiPartyMode = mode;
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-label', titles[mode]);
  modal.setAttribute('aria-modal', 'true');
  const header = document.createElement('header');
  header.textContent = titles[mode];
  const content = document.createElement('div');
  const footer = document.createElement('footer');
  const feedback = document.createElement('span');
  feedback.setAttribute('role', 'status');
  const done = button('結束', () => {
    submit(selection, { kind: 'cancel' });
    close();
  });
  done.dataset.xingaiPartyDone = '';
  footer.append(feedback, done);
  modal.append(header, content, footer);

  function command(action: PartyCommand) {
    const next = submit(selection, action);
    if (next) selection = next;
    return next;
  }

  function showRoster() {
    const controls = columns.map(([column, label]) => {
      const control = button(label, () => {
        if (command({ kind: 'sort', column })) paint();
      });
      control.dataset.xingaiPartySort = column;
      return control;
    });
    const { wrapper, body } = table(controls);
    content.append(wrapper);

    function paint() {
      body.replaceChildren();
      for (const [index, [column, label]] of columns.entries()) {
        const control = controls[index];
        const sort = selection.sort;
        const active = sort?.column === column;
        control.textContent = active
          ? `${label} ${sort.descending ? '▼' : '▲'}`
          : label;
        const cell = control.parentElement!;
        if (active)
          cell.setAttribute(
            'aria-sort',
            sort.descending ? 'descending' : 'ascending',
          );
        else cell.removeAttribute('aria-sort');
      }
      for (const person of selection.people) {
        const row = addRow(
          body,
          columns.map(([column]) => {
            if (column === 'id') return person.name;
            if (column === 'classId')
              return data.sortiePerson(person.id).className;
            return person[column];
          }),
        );
        row.dataset.xingaiPartyPerson = String(person.id);
      }
    }
    paint();
  }

  function showInventory() {
    const tabs = document.createElement('nav');
    const lists = document.createElement('div');
    const equipment = button('武具一覽', () => paint(false));
    const items = button('道具一覽', () => paint(true));
    tabs.append(equipment, items);
    content.append(tabs, lists);
    feedback.textContent = `現金 ${selection.gold}`;

    function paint(consumables: boolean) {
      equipment.setAttribute('aria-pressed', String(!consumables));
      items.setAttribute('aria-pressed', String(consumables));
      const { wrapper, body } = table(
        consumables
          ? ['名稱', '庫存']
          : ['名稱', '持有者', '類別', 'Lv', 'Exp'],
      );
      if (consumables) {
        for (const item of selection.consumables)
          addRow(body, [item.name, item.count]);
      } else {
        for (const entry of selection.warehouse)
          addRow(body, [
            entry.name,
            '倉庫',
            gear[entry.category] ?? '—',
            gearLevel(entry.level),
            entry.exp,
          ]);
        const people = [...selection.people].sort((a, b) => a.id - b.id);
        for (const [slot, category] of gear.entries())
          for (const person of people) {
            const worn = person.worn[slot];
            if (worn)
              addRow(body, [
                data.itemName(worn.id),
                person.name,
                category,
                gearLevel(worn.level),
                worn.exp,
              ]);
          }
      }
      lists.replaceChildren(wrapper);
    }
    paint(false);
  }

  function showEquipment() {
    const { outerFrame, warehouse, close, listInset, rowHeight } =
      equipmentLayout;
    place(modal, outerFrame);
    place(done, close);
    content.dataset.xingaiEquipment = '';
    header.textContent = '装备';
    modal.setAttribute('aria-label', header.textContent);
    done.textContent = '结束';

    function addControl<T extends HTMLElement>(
      node: T,
      rect: WindowRect,
      kind?: string,
    ) {
      place(node, rect);
      if (kind) node.dataset.xingaiEquipmentControl = kind;
      content.append(node);
      return node;
    }

    const group = addControl(
      document.createElement('div'),
      equipmentDialogRect(2, 1, 235, 253),
      'warehouse-frame',
    );
    const legend = document.createElement('span');
    legend.textContent = '仓库列表';
    group.append(legend);
    addControl(
      document.createElement('div'),
      equipmentDialogRect(239, 2, 1, 272),
      'divider',
    );

    const list = addControl(
      document.createElement('div'),
      warehouse,
      'warehouse',
    );
    list.style.setProperty('--warehouse-inset', `${listInset}px`);
    list.style.setProperty('--warehouse-row', `${rowHeight}px`);
    list.setAttribute('aria-label', legend.textContent);
    const headings = document.createElement('div');
    headings.dataset.xingaiWarehouseHeadings = '';
    for (const heading of ['名称', '属性', 'Lv', 'Exp', '效果', '特殊效果']) {
      const cell = document.createElement('span');
      cell.textContent = heading;
      headings.append(cell);
    }
    const rows = document.createElement('div');
    rows.dataset.xingaiWarehouseRows = '';
    list.append(headings, rows);

    const people = addControl(
      document.createElement('select'),
      equipmentDialogRect(341, 3, 109, 12),
      'person',
    );
    const personPanel = document.createElement('div');
    personPanel.dataset.xingaiEquipmentPerson = '';
    personPanel.append(people);
    content.append(personPanel);
    people.setAttribute('aria-label', '武将');
    for (const person of selection.people)
      people.add(new Option(person.name, String(person.id)));
    const face = addControl(
      document.createElement('div'),
      equipmentDialogRect(250, 3, 80, 80),
      'face',
    );

    function field(text: string, rect: WindowRect, kind?: string) {
      const node = addControl(document.createElement('span'), rect, kind);
      node.textContent = text;
      return node;
    }

    field('Lv', equipmentDialogRect(245, 85, 12, 10));
    const level = field('', equipmentDialogRect(255, 85, 11, 10), 'level');
    const unitClass = field('', equipmentDialogRect(270, 85, 61, 10), 'class');
    const stats = equipmentStats.map((name, index) => {
      const y = 97 + 12 * index;
      field(name, equipmentDialogRect(245, y, 25, 10));
      return {
        value: field('', equipmentDialogRect(270, y, 29, 10), 'stat'),
        delta: field('', equipmentDialogRect(302, y, 29, 10), 'stat'),
      };
    });

    const slots = equipmentGear.map((label, equipmentSlot) => {
      const y = 25 + 56 * equipmentSlot;
      addControl(
        document.createElement('div'),
        equipmentDialogRect(341, y - 4, 110, 55),
        'slot-frame',
      );
      const control = addControl(
        button('', () => {
          const person = selection.people[people.selectedIndex];
          if (person)
            change({ kind: 'unequip', person: person.id, equipmentSlot });
        }),
        equipmentDialogRect(341, y, 110, 51),
        'slot',
      );
      control.dataset.xingaiEquipmentSlot = String(equipmentSlot);
      const title = document.createElement('span');
      title.dataset.xingaiEquipmentSlotTitle = '';
      const separator = document.createElement('span');
      separator.dataset.xingaiEquipmentSlotSeparator = '';
      separator.textContent = ' · ';
      const itemName = document.createTextNode('');
      title.append(label, separator, itemName);
      const icon = document.createElement('span');
      icon.dataset.xingaiEquipmentIcon = 'large';
      const progress = document.createElement('span');
      progress.dataset.xingaiEquipmentProgress = '';
      const xpLabel = document.createTextNode('');
      const bar = document.createElement('span');
      progress.append(xpLabel, bar);
      const bonus = document.createElement('span');
      bonus.dataset.xingaiEquipmentBonus = '';
      const special = document.createElement('span');
      special.dataset.xingaiEquipmentSpecial = '';
      control.append(icon, progress, bonus, special, title);
      return {
        control,
        itemName,
        icon,
        progress,
        xpLabel,
        bar,
        bonus,
        special,
      };
    });

    const skills = addControl(
      document.createElement('div'),
      equipmentDialogRect(242, 194, 97, 79),
      'skills',
    );
    skills.setAttribute('aria-label', '特技');
    const description = field(
      '',
      equipmentDialogRect(341, 194, 110, 77),
      'description',
    );

    const previous = addControl(
      button('上一武将', () => step(-1)),
      equipmentDialogRect(163, 256, 36, 15),
    );
    const next = addControl(
      button('下一武将', () => step(1)),
      equipmentDialogRect(200, 256, 36, 15),
    );
    const defaults = [
      addControl(
        button('自动装备', () => change({ kind: 'restore-defaults' })),
        equipmentDialogRect(3, 256, 36, 15),
      ),
      addControl(
        button('设为默认装备', () => change({ kind: 'record-defaults' })),
        equipmentDialogRect(40, 256, 51, 15),
      ),
      addControl(
        button('卸除装备', () => change({ kind: 'unequip-all' })),
        equipmentDialogRect(92, 256, 36, 15),
      ),
    ];
    addControl(feedback, equipmentDialogRect(3, 242, 228, 10), 'feedback');
    let selectedRow = -1;
    let previewSelection = false;
    let hoveredSlot: number | undefined;
    let focusedSlot: number | undefined;
    let records = new Map<number, EquipmentItem>();
    let formats = new Uint8Array(0);
    let portraitKey: string | undefined;

    function selectPerson() {
      selectedRow = -1;
      previewSelection = false;
      hoveredSlot = focusedSlot = undefined;
      paint();
    }

    people.onchange = selectPerson;

    function step(amount: number) {
      people.selectedIndex += amount;
      selectPerson();
    }

    function change(action: PartyCommand) {
      if (command(action)) {
        previewSelection = action.kind === 'equip';
        hoveredSlot = focusedSlot = undefined;
        feedback.textContent =
          action.kind === 'record-defaults' ? '设置成功。' : '';
        paint();
        people.focus({ preventScroll: true });
      } else {
        feedback.textContent = '无法变更装备';
      }
    }

    function paintDetails() {
      const person = selection.people[people.selectedIndex];
      const slot =
        hoveredSlot ??
        focusedSlot ??
        (previewSelection ? selection.warehouse[selectedRow]?.slot : undefined);
      const detail = person && data.equipmentDetail(person.id, slot);
      const statOrder = [5, 6, 0, 1, 2, 3, 4, 7];
      stats.forEach(({ value, delta }, index) => {
        const stat = statOrder[index];
        value.textContent = detail ? String(detail.stats[stat]) : '';
        const difference = detail?.deltas[stat] ?? 0;
        delta.textContent = difference
          ? `${difference > 0 ? '+' : ''}${difference}`
          : '';
        delta.style.color = difference > 0 ? '#0000c8' : '#c80000';
      });
      const innateSkills =
        detail?.skills
          .map(({ name, value }) => `${name} ${value}`)
          .join('\n') ?? '';
      if (skills.textContent !== innateSkills)
        skills.textContent = innateSkills;
      description.textContent = detail
        ? [
            '专属技能：',
            ...skillLines(detail.exclusive),
            '套装技能：',
            ...skillLines(detail.sets),
          ].join('\n')
        : '';
    }

    function skillLines(
      effects: ReturnType<typeof data.equipmentDetail>['exclusive'],
    ) {
      return effects.length
        ? effects.map(({ name, value }) => `  ${name}  ${value}`)
        : ['  --'];
    }

    function paint() {
      const person = selection.people[people.selectedIndex];
      const enabled = selection.equipmentEnabled && !!person?.canEquip;
      for (const control of defaults) control.disabled = !enabled;
      people.disabled = !selection.people.length;
      previous.disabled = people.selectedIndex <= 0;
      next.disabled = people.selectedIndex >= selection.people.length - 1;
      const portrait = person && data.portrait(person.id).resource;
      if (portrait !== portraitKey) {
        portraitKey = portrait;
        face.replaceChildren();
        if (portrait) {
          const picture = document.createElement('span');
          face.append(picture);
          assets?.texture(portrait, [picture]);
        }
      }
      level.textContent = person ? String(person.level) : '';
      unitClass.textContent = person
        ? data.sortiePerson(person.id).className
        : '';
      const pictures = new Map<string, HTMLElement[]>();
      const icon = (node: HTMLElement, size: 'small' | 'large', id: number) => {
        const number = records.get(id)?.icon ?? id;
        const path = `gfx/icons/items/${size}/${String(number).padStart(3, '0')}.png`;
        const nodes = pictures.get(path);
        if (nodes) nodes.push(node);
        else pictures.set(path, [node]);
      };
      for (const [index, slot] of slots.entries()) {
        const worn = person?.worn[index];
        const item = worn && records.get(worn.id);
        slot.itemName.data = worn ? data.itemName(worn.id) : '';
        slot.control.disabled = !enabled || !worn;
        slot.icon.replaceChildren();
        if (worn) {
          const picture = document.createElement('span');
          slot.icon.append(picture);
          icon(picture, 'large', worn.id);
        }
        slot.progress.hidden = !worn || index === 2;
        if (worn && index !== 2) {
          const maximum = item?.treasure ? 200 : 100;
          const maxed = worn.exp === 0xff;
          const xp = maxed ? 'MAX' : `${worn.exp}/${maximum}`;
          slot.xpLabel.data = `Lv ${worn.level}\u3000Exp `;
          slot.bar.textContent = xp;
          slot.bar.style.setProperty(
            '--equipment-progress',
            `${maxed ? 100 : Math.min(100, (worn.exp / maximum) * 100)}%`,
          );
        }
        const kind = (item?.type ?? 0) >> 1;
        const amount = item && worn ? itemBonus(item, worn.level) : undefined;
        const stat =
          index === 1 ? '防御' : kind === 7 || kind === 8 ? '精神' : '攻击';
        slot.bonus.textContent =
          index < 2 && amount !== undefined
            ? `${stat} +${amount}${kind === 9 ? `\u3000精神 +${amount}` : ''}`
            : '';
        slot.special.textContent =
          item?.treasure || (item && index === 2)
            ? specialEffect(item, formats)
            : '';
      }

      selectedRow = Math.min(selectedRow, selection.warehouse.length - 1);
      const entries = selection.warehouse.map((entry, index) => {
        const item = records.get(entry.id);
        const row = document.createElement('div');
        row.dataset.xingaiWarehouseRow = '';
        if (selectedRow === index) row.dataset.selected = '';
        row.onpointerenter = () => {
          hoveredSlot = entry.slot;
          paintDetails();
        };
        row.onpointerleave = () => {
          if (hoveredSlot === entry.slot) hoveredSlot = undefined;
          paintDetails();
        };
        const control = button(entry.name, () => {
          if (!person) return;
          selectedRow = index;
          change({
            kind: 'equip',
            person: person.id,
            warehouseSlot: entry.slot,
          });
        });
        control.dataset.xingaiWarehouseSlot = String(entry.slot);
        control.disabled =
          !enabled || !person || !entry.eligible.includes(person.id);
        control.onfocus = () => {
          focusedSlot = entry.slot;
          paintDetails();
        };
        control.onblur = () => {
          if (focusedSlot === entry.slot) focusedSlot = undefined;
          paintDetails();
        };
        const picture = document.createElement('span');
        picture.dataset.xingaiEquipmentIcon = 'small';
        picture.setAttribute('aria-hidden', 'true');
        icon(picture, 'small', entry.id);
        row.append(control, picture);
        const accessory = entry.category === 2;
        const cells = [
          item?.equip_type_name || equipmentGear[entry.category] || '',
          accessory ? '--' : entry.level,
          accessory ? '--' : entry.exp === 0xff ? 'MAX' : entry.exp,
          item
            ? accessory
              ? effectValue(item, formats)
              : `+${itemBonus(item, entry.level)}`
            : '',
          item ? specialEffect(item, formats) : '',
        ];
        for (const value of cells) {
          const cell = document.createElement('span');
          cell.textContent = String(value);
          row.append(cell);
        }
        if (item?.effect_name) control.title = specialEffect(item, formats);
        return row;
      });
      rows.replaceChildren(...entries);
      paintDetails();
      for (const [key, nodes] of pictures) assets?.texture(key, nodes);
    }

    paint();
    if (assets) {
      void Promise.allSettled([
        assets.content
          .read('data/items.json')
          .then(
            (bytes) =>
              JSON.parse(new TextDecoder().decode(bytes)) as EquipmentItem[],
          ),
        assets.content.read('data/exe_image.bin').then((bytes) => {
          const offset = 0x4cb6ba - IMAGE_BASE;
          return bytes.slice(offset, offset + 256 - 0x1a);
        }),
      ]).then(([items, table]) => {
        if (assets.signal.aborted) return;
        if (items.status === 'fulfilled')
          records = new Map(items.value.map((item) => [item.id, item]));
        if (table.status === 'fulfilled') formats = new Uint8Array(table.value);
        paint();
      });
    }
  }

  if (mode === 'roster') showRoster();
  else if (mode === 'inventory') showInventory();
  else showEquipment();

  modal.onkeydown = (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    done.click();
  };
  return modal;
}
