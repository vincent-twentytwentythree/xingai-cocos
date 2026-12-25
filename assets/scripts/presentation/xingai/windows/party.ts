import type { CampaignWindowData } from '../../../application/xingai/session/campaign';
import type {
  PartyCommand,
  PartySelection,
} from '../../../application/xingai/session/session';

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
  data: Pick<CampaignWindowData, 'itemName' | 'sortiePerson'>,
  close: () => void,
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
    content.dataset.xingaiEquipment = '';
    const warehouse = document.createElement('fieldset');
    const warehouseTitle = document.createElement('legend');
    warehouseTitle.textContent = '倉庫列表';
    const { wrapper, body } = table(['名稱', '類別', 'Lv', 'Exp']);
    warehouse.append(warehouseTitle, wrapper);
    const panel = document.createElement('div');
    panel.dataset.xingaiEquipmentPerson = '';
    const label = document.createElement('label');
    label.textContent = '武將';
    const people = document.createElement('select');
    for (const person of selection.people)
      people.add(new Option(person.name, String(person.id)));
    label.append(people);
    const details = document.createElement('div');
    const slots = document.createElement('div');
    slots.dataset.xingaiEquipmentSlots = '';
    const previous = button('上一武將', () => step(-1));
    const next = button('下一武將', () => step(1));
    const navigation = document.createElement('nav');
    navigation.append(previous, next);
    panel.append(label, details, slots, navigation);
    content.append(warehouse, panel);
    const defaults = document.createElement('nav');
    defaults.append(
      button('自動裝備', () => change({ kind: 'restore-defaults' })),
      button('設為預設裝備', () => change({ kind: 'record-defaults' })),
      button('卸除裝備', () => change({ kind: 'unequip-all' })),
    );
    footer.prepend(defaults);
    people.onchange = paint;

    function step(amount: number) {
      people.selectedIndex += amount;
      paint();
    }

    function change(action: PartyCommand, focus?: HTMLElement) {
      if (command(action)) {
        feedback.textContent =
          action.kind === 'record-defaults' ? '已儲存預設裝備' : '';
        paint();
        focus?.focus({ preventScroll: true });
      } else {
        feedback.textContent = '無法變更裝備';
      }
    }

    function paint() {
      const person = selection.people.find(
        ({ id }) => String(id) === people.value,
      );
      const enabled = selection.equipmentEnabled && !!person?.canEquip;
      for (const control of defaults.querySelectorAll('button'))
        control.disabled = !enabled;
      people.disabled = !selection.people.length;
      previous.disabled = people.selectedIndex <= 0;
      next.disabled = people.selectedIndex >= selection.people.length - 1;
      details.textContent = person
        ? [
            data.sortiePerson(person.id).className,
            ...columns
              .slice(2)
              .map(([column, label]) => `${label} ${person[column]}`),
          ].join(' · ')
        : '';
      slots.replaceChildren();
      for (const [equipmentSlot, category] of gear.entries()) {
        const item = person?.worn[equipmentSlot];
        const control = button(
          `${category} · ${item ? data.itemName(item.id) : '—'}`,
          () => {
            if (person)
              change(
                { kind: 'unequip', person: person.id, equipmentSlot },
                people,
              );
          },
        );
        control.dataset.xingaiEquipmentSlot = String(equipmentSlot);
        control.disabled = !enabled || !item;
        slots.append(control);
      }
      body.replaceChildren();
      for (const item of selection.warehouse) {
        const control = button(item.name, () => {
          if (person)
            change(
              { kind: 'equip', person: person.id, warehouseSlot: item.slot },
              people,
            );
        });
        control.dataset.xingaiWarehouseSlot = String(item.slot);
        control.disabled =
          !enabled || !person || !item.eligible.includes(person.id);
        addRow(body, [
          control,
          gear[item.category] ?? '—',
          gearLevel(item.level),
          item.exp,
        ]);
      }
    }
    paint();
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
