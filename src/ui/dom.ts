type Child = Node | string;

/** Creates a page element with a class and contents in one line. */
export function element<Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  className = '',
  ...children: Child[]
): HTMLElementTagNameMap[Tag] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

export function button(label: string, className: string, onClick: () => void): HTMLButtonElement {
  const node = element('button', className, label);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

/** Writes text only when it changed, so updating every frame costs almost nothing. */
export function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

export interface SliderOptions {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  format: (value: number) => string;
  onInput: (value: number) => void;
}

export interface Slider {
  root: HTMLElement;
  set: (value: number) => void;
}

export function slider(options: SliderOptions): Slider {
  const input = element('input', 'slider');
  input.type = 'range';
  input.min = String(options.min);
  input.max = String(options.max);
  input.step = String(options.step);
  const output = element('output', 'setting-value');
  const show = (value: number): void => {
    input.value = String(value);
    setText(output, options.format(value));
  };
  show(options.value);
  input.addEventListener('input', () => {
    const value = Number(input.value);
    setText(output, options.format(value));
    options.onInput(value);
  });
  const root = element(
    'label',
    'setting',
    element('span', 'setting-name', options.label),
    output,
    input,
  );
  return { root, set: show };
}

export function checkbox(
  label: string,
  value: boolean,
  onChange: (value: boolean) => void,
): HTMLElement {
  const input = element('input', 'checkbox');
  input.type = 'checkbox';
  input.checked = value;
  input.addEventListener('change', () => onChange(input.checked));
  return element('label', 'setting setting-check', input, element('span', 'setting-name', label));
}

export interface Segments<T extends string> {
  root: HTMLElement;
  set: (value: T) => void;
}

/** A row of buttons of which exactly one is chosen. */
export function segments<T extends string>(options: {
  label: string;
  /** Each button gets this as a data attribute, so that it can be found by tests. */
  name: string;
  choices: readonly { value: T; label: string }[];
  value: T;
  onChoose: (value: T) => void;
}): Segments<T> {
  const root = element('div', 'segments');
  root.setAttribute('role', 'radiogroup');
  root.setAttribute('aria-label', options.label);
  const nodes = options.choices.map(({ value, label }) => {
    const node = button(label, 'segment', () => options.onChoose(value));
    node.setAttribute('role', 'radio');
    node.dataset[options.name] = value;
    root.append(node);
    return { value, node };
  });
  const set = (current: T): void => {
    for (const { value, node } of nodes) node.setAttribute('aria-checked', String(value === current));
  };
  set(options.value);
  return { root, set };
}

/** 9.25 -> "09:15" */
export function formatClock(hour: number, minute: number): string {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function formatScale(scale: number): string {
  return `${scale}×`;
}
