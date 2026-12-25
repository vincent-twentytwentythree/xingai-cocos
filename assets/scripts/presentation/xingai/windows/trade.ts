import type {
  TradeCommand,
  TradeSelection,
} from '../../../application/xingai/session/session';

export const tradeTitle = { buy: '买进', sell: '卖出' } as const;

export type SubmitTrade = (
  selection: TradeSelection,
  command: TradeCommand,
) => TradeSelection | undefined;

function button(text: string, action: () => void) {
  const control = document.createElement('button');
  control.type = 'button';
  control.textContent = text;
  control.onclick = action;
  return control;
}

export function createTradeWindow(
  initial: TradeSelection,
  submit: SubmitTrade,
  personName: (id: number) => string,
  close: () => void,
): HTMLElement {
  let selection = initial;
  const buying = initial.mode === 'buy';
  const title = tradeTitle[initial.mode];
  const modal = document.createElement('section');
  modal.dataset.xingaiWindowModal = 'trade';
  modal.dataset.xingaiTradeMode = initial.mode;
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-label', title);
  modal.setAttribute('aria-modal', 'true');
  const header = document.createElement('header');
  header.textContent = title;
  const tabs = document.createElement('nav');
  tabs.setAttribute('aria-label', buying ? '商品列表' : '仓库列表');
  const list = document.createElement('div');
  list.dataset.xingaiTradeList = '';
  const transaction = document.createElement('form');
  transaction.dataset.xingaiTradeTransaction = '';
  transaction.hidden = true;
  const gold = document.createElement('span');
  gold.dataset.xingaiTradeGold = '';
  gold.setAttribute('aria-live', 'polite');
  const footer = document.createElement('footer');
  const done = button('结束', () => {
    submit(selection, { kind: 'cancel' });
    close();
  });
  done.dataset.xingaiTradeDone = '';
  footer.append(gold, done);
  modal.append(header, tabs, list, transaction, footer);

  let category: 'equipment' | 'items' = 'equipment';
  let selected: HTMLButtonElement | undefined;
  const equipmentTab = button('武器店', () => switchTab('equipment'));
  equipmentTab.dataset.xingaiTradeTab = 'equipment';
  const itemsTab = button('道具店', () => switchTab('items'));
  itemsTab.dataset.xingaiTradeTab = 'items';
  tabs.append(equipmentTab, itemsTab);

  function clearTransaction() {
    selected?.setAttribute('aria-pressed', 'false');
    selected = undefined;
    transaction.hidden = true;
    transaction.replaceChildren();
    transaction.onsubmit = null;
  }

  function cancelTransaction() {
    const row = selected;
    clearTransaction();
    row?.focus();
  }

  function switchTab(next: typeof category) {
    if (next === category) return;
    category = next;
    clearTransaction();
    list.scrollTop = 0;
    render();
  }

  function render() {
    equipmentTab.setAttribute('aria-pressed', String(category === 'equipment'));
    itemsTab.setAttribute('aria-pressed', String(category === 'items'));
    gold.textContent = `现金 ${selection.gold}`;
    const rows = selection[category];
    const controls = rows.map((row) => {
      const gear = 'eligible' in row ? row : undefined;
      const name =
        gear && !buying && gear.level !== 255
          ? `Lv.${gear.level} ${row.name}`
          : row.name;
      const control = button('', () => begin(control, name, row));
      for (const value of [
        name,
        row.price < 0 ? '—' : String(row.price),
        String(row.stock),
      ]) {
        const cell = document.createElement('span');
        cell.textContent = value;
        control.append(cell);
      }
      control.dataset.xingaiTradeRow = String(
        !buying && gear ? gear.slot : row.id,
      );
      control.setAttribute('aria-pressed', 'false');
      control.disabled = row.maxCount < 1;
      return control;
    });
    const fields = document.createElement('div');
    fields.dataset.xingaiTradeFields = '';
    for (const value of ['名称', '价格', '库存']) {
      const cell = document.createElement('span');
      cell.textContent = value;
      fields.append(cell);
    }
    list.replaceChildren(fields, ...controls);
    if (!rows.length) list.append('没有可交易的物品。');
  }

  function begin(
    control: HTMLButtonElement,
    name: string,
    row: TradeSelection['equipment'][number] | TradeSelection['items'][number],
  ) {
    clearTransaction();
    selected = control;
    control.setAttribute('aria-pressed', 'true');
    transaction.hidden = false;
    const description = document.createElement('span');
    const confirm = document.createElement('button');
    confirm.type = 'submit';
    confirm.textContent = '确定';
    confirm.dataset.xingaiTradeConfirm = '';
    const cancel = button('取消', cancelTransaction);
    cancel.dataset.xingaiTradeCancel = '';
    const status = document.createElement('span');
    status.setAttribute('role', 'status');
    let command: () => TradeCommand;
    let focus: HTMLElement = confirm;
    transaction.append(description);
    if ('eligible' in row) {
      description.textContent = `${title} ${name}（${row.price}）？`;
      if (buying) {
        const label = document.createElement('label');
        label.textContent = '装备武将';
        const people = document.createElement('select');
        people.dataset.xingaiTradePerson = '';
        for (const id of row.eligible) {
          const option = document.createElement('option');
          option.value = String(id);
          option.textContent = personName(id) || String(id);
          people.append(option);
        }
        command = () => ({
          kind: 'buy-equipment',
          item: row.id,
          person: Number(people.value),
        });
        focus = people;
        label.append(people);
        transaction.append(label);
      } else {
        command = () => ({ kind: 'sell-equipment', slot: row.slot });
      }
    } else {
      description.textContent = `${title} ${name}`;
      const label = document.createElement('label');
      label.textContent = `数量（1–${row.maxCount}）`;
      const quantity = document.createElement('input');
      quantity.type = 'number';
      quantity.min = '1';
      quantity.max = String(row.maxCount);
      quantity.value = '1';
      quantity.required = true;
      quantity.dataset.xingaiTradeQuantity = '';
      command = () => ({
        kind: buying ? 'buy-items' : 'sell-items',
        item: row.id,
        count: quantity.valueAsNumber,
      });
      focus = quantity;
      label.append(quantity);
      transaction.append(label);
    }
    transaction.append(confirm, cancel, status);
    transaction.onsubmit = (event) => {
      event.preventDefault();
      const next = submit(selection, command());
      if (!next) {
        status.textContent = '无法完成交易。';
        return;
      }
      selection = next;
      clearTransaction();
      render();
      (category === 'equipment' ? equipmentTab : itemsTab).focus({
        preventScroll: true,
      });
    };
    focus.focus({ preventScroll: true });
  }

  modal.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    if (selected) cancelTransaction();
    else done.click();
  });
  render();
  return modal;
}
