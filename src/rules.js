// Правила предметной области: тарифы, статусы, проверки. Без обращения к базе.

const DELIVERY = {
  standard: { cost: 990, hours: 72, priority: 2 },
  express: { cost: 2490, hours: 3, priority: 1 },
};

const STATUSES = {
  'Новый': { text: 'Заказ принят и ждет курьера', next: ['ПереданКурьеру', 'Отменен'] },
  // Остался только для заказов, созданных раньше.
  'ВОбработке': { text: 'Заказ собирается на складе', next: ['ПереданКурьеру', 'Отменен'] },
  'ПереданКурьеру': { text: 'Курьер взял заказ', next: ['ВПути'] },
  'ВПути': { text: 'Курьер в пути к получателю', next: ['Доставлен'] },
  'Доставлен': { text: 'Заказ доставлен', next: [] },
  'Отменен': { text: 'Заказ отменен', next: [] },
};

const str = (v) => (typeof v === 'string' ? v.trim() : '');

// +7XXXXXXXXXX или пустая строка, если номер неверный.
function normalizePhone(value) {
  let digits = str(value).replace(/[\s()-]/g, '');
  if (digits.startsWith('+7')) digits = digits.slice(2);
  else if (/^[78]\d{10}$/.test(digits)) digits = digits.slice(1);
  return /^\d{10}$/.test(digits) ? '+7' + digits : '';
}

function checkRegistration(body) {
  const data = {
    name: str(body.name),
    login: str(body.login).toLowerCase(),
    password: typeof body.password === 'string' ? body.password : '',
    phone: normalizePhone(body.phone),
    role: str(body.role) || 'client',
  };
  const errors = [];
  if (data.name.length < 2 || data.name.length > 100) errors.push('Укажите имя (от 2 до 100 символов).');
  if (!/^[a-z0-9_]{3,30}$/.test(data.login)) errors.push('Логин: от 3 до 30 латинских букв, цифр или знаков _.');
  if (data.password.length < 6 || data.password.length > 100) errors.push('Пароль: от 6 до 100 символов.');
  if (!data.phone) errors.push('Телефон укажите в формате +7XXXXXXXXXX.');
  if (!['client', 'courier'].includes(data.role)) errors.push('role: client или courier.');
  return { data, errors };
}

function checkAddressAndPhone(address, phone) {
  const errors = [];
  if (address.length < 5 || address.length > 200) errors.push('Укажите адрес доставки (от 5 до 200 символов).');
  if (!phone) errors.push('Телефон получателя укажите в формате +7XXXXXXXXXX.');
  return errors;
}

// Стоимость, срок и приоритет считает только сервер.
function buildOrder(body, now = new Date()) {
  const type = str(body.deliveryType) || 'standard';
  if (!Object.hasOwn(DELIVERY, type)) return { errors: ['deliveryType: standard или express.'] };

  const address = str(body.address);
  const phone = normalizePhone(body.phone);
  const errors = checkAddressAndPhone(address, phone);

  const items = [];
  const list = Array.isArray(body.items) ? body.items : [];
  if (list.length === 0 || list.length > 50) errors.push('Добавьте от 1 до 50 товаров.');
  for (const item of list.slice(0, 50)) {
    const name = str(item?.name);
    const quantity = item?.quantity;
    const price = item?.price;
    const valid = name && name.length <= 100
      && Number.isInteger(quantity) && quantity > 0 && quantity <= 1000
      && typeof price === 'number' && price >= 0.01 && price <= 10_000_000;
    if (!valid) {
      errors.push('У каждого товара должны быть наименование, целое количество и цена больше нуля.');
      break;
    }
    const cents = Math.round(price * 100);
    items.push({ name, quantity, price: cents / 100, sum: (cents * quantity) / 100 });
  }
  if (errors.length) return { errors };

  const { cost, hours, priority } = DELIVERY[type];
  const total = items.reduce((sum, i) => sum + Math.round(i.sum * 100), cost * 100) / 100;
  return {
    errors,
    order: {
      type, address, phone, items, priority, cost, total,
      createdAt: now,
      deadline: new Date(now.getTime() + hours * 3600_000),
    },
  };
}

module.exports = { STATUSES, str, normalizePhone, checkRegistration, checkAddressAndPhone, buildOrder };
