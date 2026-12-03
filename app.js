(() => {
  const $ = (id) => document.getElementById(id);
  const STORAGE_KEY = 'weighbridge120t.records.v1';
  const SETTINGS_KEY = 'weighbridge120t.settings.v1';
  const CAPACITY = 500000;
  const desktop = window.desktopBridge && window.desktopBridge.isDesktop;
  let activeUser = null;
  let startSerialMonitoring = null;
  let stopSerialMonitoring = null;
  let serialMonitorTimer = null;
  let records = desktop ? [] : readJSON(STORAGE_KEY, []);
  let settings = readJSON(SETTINGS_KEY, { systemName: 'Weighbridge 120T' });
  const DEFAULT_WEIGHT_FIELDS = [
    { id: 'firstWeight', key: 'firstWeight', label: 'الوزنة الأولى', type: 'system', enabled: true, builtin: true, system: true },
    { id: 'secondWeight', key: 'secondWeight', label: 'الوزنة الثانية', type: 'system', enabled: true, builtin: true, system: true },
    { id: 'customer', key: 'customer', label: 'اسم العميل / الشركة', placeholder: 'اسم العميل أو الشركة', type: 'text', enabled: true, builtin: true },
    { id: 'customerType', key: 'customerType', label: 'تصنيف الجهة', type: 'select', enabled: true, builtin: true },
    { id: 'driver', key: 'driver', label: 'اسم السائق', placeholder: 'اسم السائق', type: 'text', enabled: true, builtin: true },
    { id: 'shipment', key: 'shipment', label: 'اسم الشحنة', placeholder: 'اسم أو وصف الشحنة', type: 'text', enabled: true, builtin: true },
    { id: 'governorate', key: 'governorate', label: 'المحافظة', placeholder: 'اكتب المحافظة', type: 'text', enabled: true, builtin: true },
    { id: 'movementType', key: 'movementType', label: 'نوع الحركة', type: 'select', enabled: true, builtin: true },
    { id: 'plate', key: 'plate', label: 'رقم السيارة', placeholder: 'مثال: أ ب ج 1234', type: 'text', enabled: true, builtin: true },
    { id: 'trailer', key: 'trailer', label: 'رقم المقطورة', placeholder: 'رقم المقطورة', type: 'text', enabled: true, builtin: true }
  ];
  const DEFAULT_TICKET_HEADER_COLUMNS = {
    right: ['محافظة الغربية', 'مدينة السادات', 'المدفن الصحي'],
    center: ['', '', ''],
    left: ['', '', '']
  };
  const DEFAULT_TICKET_FIELDS = [
    { id: 'ticket-customer', kind: 'field', key: 'customer', label: 'اسم العميل' },
    { id: 'ticket-driver', kind: 'field', key: 'driver', label: 'اسم السائق' },
    { id: 'ticket-movement', kind: 'field', key: 'movementType', label: 'نوع الحركة' },
    { id: 'ticket-plate', kind: 'field', key: 'plate', label: 'رقم السيارة' },
    { id: 'ticket-trailer', kind: 'field', key: 'trailer', label: 'رقم المقطورة' },
    { id: 'ticket-governorate', kind: 'field', key: 'governorate', label: 'المحافظة' },
    { id: 'ticket-shipment', kind: 'field', key: 'shipment', label: 'اسم الشحنة' },
    { id: 'ticket-date', kind: 'field', key: 'createdAt', label: 'تاريخ العملية' },
    { id: 'ticket-first', kind: 'field', key: 'firstWeight', label: 'الوزنة الأولى' },
    { id: 'ticket-second', kind: 'field', key: 'secondWeight', label: 'الوزنة الثانية' },
    { id: 'ticket-net', kind: 'field', key: 'netWeight', label: 'صافي الحمولة' }
  ];
  let liveWeight = 0;
  let rawScaleWeight = null;
  let isStable = true;
  let activeWeightSource = "waiting";
  let ticketSaved = false;
  let activeRecord = null;
  let editingSupervisorRecordId = null;
  let toastTimer = null;
  let serialPort = null;
  let serialReader = null;
  let serialReading = false;
  let desktopSerialBuffer = '';
  let legacySerialBuffer = '';
  let legacySerialFlushTimer = null;
  let autoScanFlushTimer = null;
  let serialRequestTimer = null;
  let serialRequestBusy = false;
  let autoScanBuffer = '';
  let autoScanReadings = [];
  let autoScanDetected = null;
  let autoScanAttemptActive = false;
  let autoScanRunning = false;
  let autoDetectionEnabled = true;
  let autoRetryAt = 0;
  let lastPortsSignature = null;

  const DEVICE_EXPLORER_KEY = 'weighbridge120t.deviceExplorer.v1';
  const savedDeviceExplorer = readJSON(DEVICE_EXPLORER_KEY, {});
  let deviceExplorerPorts = Array.isArray(savedDeviceExplorer.ports) ? savedDeviceExplorer.ports : [];
  let deviceExplorerSamples = Array.isArray(savedDeviceExplorer.samples) ? savedDeviceExplorer.samples : [];
  let deviceExplorerScanAt = savedDeviceExplorer.scanAt || '';
  let deviceExplorerSelectedPath = '';
  let deviceExplorerCaptureActive = false;
  let deviceExplorerRawBuffer = '';
  let deviceExplorerLastProtocol = savedDeviceExplorer.lastProtocol || null;
  let deviceExplorerCurrentConfig = null;
  let deviceExplorerSaveCounter = 0;
  function readJSON(key, fallback) {
    try {
      const stored = desktop ? window.desktopBridge.getItem(key) : localStorage.getItem(key);
      const value = JSON.parse(stored);
      return value ?? fallback;
    } catch { return fallback; }
  }
  function writeJSON(key, value) {
    const serialized = JSON.stringify(value);
    if (desktop) window.desktopBridge.setItem(key, serialized);
    else localStorage.setItem(key, serialized);
  }

  function getWeightFields() {
    if (!Array.isArray(settings.weightFields)) settings.weightFields = JSON.parse(JSON.stringify(DEFAULT_WEIGHT_FIELDS));
    return settings.weightFields;
  }
  function getTicketHeaderColumns() {
    if (!settings.ticketHeaderColumns || typeof settings.ticketHeaderColumns !== 'object') {
      const legacyHeader = Array.isArray(settings.ticketFields)
        ? settings.ticketFields.find(field => field.id === 'ticket-location' && field.kind === 'text')
        : null;
      if (legacyHeader) {
        const oldLines = String(legacyHeader.label || '').split('\n').map(line => line.trim()).filter(Boolean);
        if (!oldLines.some(line => line === 'محافظة الغربية')) oldLines.unshift('محافظة الغربية');
        settings.ticketHeaderColumns = { right: oldLines.slice(0, 3), center: [], left: [] };
        settings.ticketFields = settings.ticketFields.filter(field => field.id !== 'ticket-location');
      } else {
        settings.ticketHeaderColumns = JSON.parse(JSON.stringify(DEFAULT_TICKET_HEADER_COLUMNS));
      }
    }
    const columns = settings.ticketHeaderColumns;
    ['right', 'center', 'left'].forEach(key => {
      const values = Array.isArray(columns[key]) ? columns[key] : [];
      columns[key] = Array.from({ length: 3 }, (_, index) => String(values[index] ?? '').slice(0, 100));
    });
    // Migration v3: restore "مدينة السادات" to the upper heading after the previous mistaken removal.
    if (Number(settings.ticketHeaderLayoutVersion || 0) < 3) {
      const right = columns.right;
      const hasCityInHeader = ['right', 'center', 'left'].some(key =>
        columns[key].some(value => String(value || '').trim() === 'مدينة السادات')
      );
      const previousDefaultHeader =
        right[0] === 'محافظة الغربية' &&
        right[1] === 'المدفن الصحي' &&
        !String(right[2] || '').trim();
      if (!hasCityInHeader && previousDefaultHeader) {
        columns.right = ['محافظة الغربية', 'مدينة السادات', 'المدفن الصحي'];
      }
      settings.ticketHeaderLayoutVersion = 3;
      writeJSON(SETTINGS_KEY, settings);
    }
    return columns;
  }
  function getTicketFields() {
    if (!Array.isArray(settings.ticketFields)) settings.ticketFields = JSON.parse(JSON.stringify(DEFAULT_TICKET_FIELDS));
    if (settings.ticketFields.some(field => field.id === 'ticket-location')) getTicketHeaderColumns();
    return settings.ticketFields;
  }
  function weightFieldDomId(field, supervisor) {
    const ids = {
      customer: supervisor ? 'supervisorCustomer' : 'customerInput',
      customerType: supervisor ? 'supervisorCustomerType' : 'customerTypeInput',
      driver: supervisor ? 'supervisorDriver' : 'driverInput',
      shipment: supervisor ? 'supervisorShipment' : 'shipmentInput',
      governorate: supervisor ? 'supervisorGovernorate' : 'governorateInput',
      movementType: supervisor ? 'supervisorMovementType' : 'movementTypeInput',
      plate: supervisor ? 'supervisorPlate' : 'plateInput',
      trailer: supervisor ? 'supervisorTrailer' : 'trailerInput'
    };
    return ids[field.id] || ((supervisor ? 'supervisorCustom_' : 'custom_') + field.id);
  }
  function renderWeightFieldControl(field, supervisor, record) {
    const id = weightFieldDomId(field, supervisor);
    const storedValue = field.builtin
      ? (record ? record[field.key] : '')
      : (record?.customFields?.[field.key] ?? '');
    const value = storedValue === '—' ? '' : String(storedValue ?? '');
    let control = '';
    if (field.id === 'customerType') {
      control = '<select id="' + esc(id) + '" data-weight-field="' + esc(field.id) + '" data-weight-key="' + esc(field.key) + '">' +
        '<option value="customer"' + (value !== 'company' ? ' selected' : '') + '>عميل</option>' +
        '<option value="company"' + (value === 'company' ? ' selected' : '') + '>شركة</option></select>';
    } else if (field.id === 'movementType') {
      control = '<select id="' + esc(id) + '" data-weight-field="' + esc(field.id) + '" data-weight-key="' + esc(field.key) + '">' +
        '<option value="وارد"' + (value !== 'صادر' ? ' selected' : '') + '>وارد</option>' +
        '<option value="صادر"' + (value === 'صادر' ? ' selected' : '') + '>صادر</option></select>';
    } else {
      const type = ['text', 'number', 'date', 'time'].includes(field.type) ? field.type : 'text';
      const inputMarkup = '<input id="' + esc(id) + '" type="' + type + '" data-weight-field="' + esc(field.id) + '" data-weight-key="' + esc(field.key) + '"' +
        (type === 'number' ? ' step="any"' : '') +
        ' placeholder="' + esc(field.placeholder || field.label || '') + '" value="' + esc(value) + '" />';
      control = type === 'date' || type === 'time'
        ? '<div class="weight-field-with-action">' + inputMarkup +
          '<button type="button" class="weight-field-now-button" data-fill-current="' + type + '" data-fill-target="' + esc(id) + '" aria-label="' + (type === 'date' ? 'استخدم تاريخ اليوم' : 'استخدم الوقت الحالي') + '" title="' + (type === 'date' ? 'تاريخ اليوم حسب الكمبيوتر' : 'الوقت الحالي حسب الكمبيوتر') + '">' +
          (type === 'date' ? '▦' : '◷') + '</button></div>'
        : inputMarkup;
    }
    const labelClass = field.id === 'movementType' ? 'movement-type-field' :
      field.id === 'plate' ? 'vehicle-number-field' :
      field.id === 'trailer' ? 'trailer-number-field' : '';
    return '<label' + (labelClass ? ' class="' + labelClass + '"' : '') + '>' + esc(field.label) + control + '</label>';
  }
  function renderConfiguredWeightForms(supervisorRecord = null) {
    const fields = getWeightFields().filter(field => field.enabled !== false && !field.system);
    const main = $('ticketDetailsFields');
    const supervisor = $('supervisorTicketDetailsFields');
    if (main) main.innerHTML = fields.map(field => renderWeightFieldControl(field, false, null)).join('');
    if (supervisor) supervisor.innerHTML = fields.map(field => renderWeightFieldControl(field, true, supervisorRecord)).join('');
    const firstLabel = getWeightFields().find(field => field.id === 'firstWeight')?.label || 'الوزنة الأولى';
    const secondLabel = getWeightFields().find(field => field.id === 'secondWeight')?.label || 'الوزنة الثانية';
    ['firstWeightFieldLabel', 'supervisorFirstWeightFieldLabel'].forEach(id => { if ($(id)) $(id).textContent = firstLabel; });
    ['secondWeightFieldLabel', 'supervisorSecondWeightFieldLabel'].forEach(id => { if ($(id)) $(id).textContent = secondLabel; });
  }
  function collectConfiguredWeightDetails(containerId) {
    const details = { customFields: {} };
    const host = $(containerId);
    if (!host) return details;
    host.querySelectorAll('[data-weight-field]').forEach(input => {
      const fieldId = input.dataset.weightField;
      const field = getWeightFields().find(item => item.id === fieldId);
      if (!field || field.enabled === false) return;
      const value = String(input.value ?? '').trim();
      if (field.builtin) details[field.key] = value;
      else details.customFields[field.key] = value || '—';
    });
    return details;
  }
  function mergeConfiguredWeightDetails(details, existingRecord = null) {
    const merged = {
      plate: '—',
      trailer: '—',
      driver: '—',
      customer: '—',
      customerType: 'customer',
      shipment: '—',
      governorate: '—',
      movementType: 'وارد',
      ...(existingRecord || {})
    };
    getWeightFields().forEach(field => {
      if (field.enabled === false) return;
      if (field.builtin && Object.prototype.hasOwnProperty.call(details, field.key)) {
        merged[field.key] = details[field.key] || (field.key === 'movementType' ? 'وارد' : '—');
      }
    });
    merged.customFields = { ...(existingRecord?.customFields || {}), ...(details.customFields || {}) };
    return merged;
  }
  function isWeightFieldEnabled(fieldId) {
    return getWeightFields().some(field => field.id === fieldId && field.enabled !== false);
  }
  function isWeightFieldVisibleByKey(key) {
    const field = getWeightFields().find(item => item.key === key);
    return !field || field.enabled !== false;
  }
  function availableTicketFieldOptions() {
    const options = [
      { key: 'firstWeight', label: getWeightFields().find(field => field.id === 'firstWeight')?.label || 'الوزنة الأولى' },
      { key: 'secondWeight', label: getWeightFields().find(field => field.id === 'secondWeight')?.label || 'الوزنة الثانية' },
      { key: 'netWeight', label: 'صافي الحمولة' },
      { key: 'createdAt', label: 'تاريخ ووقت العملية' },
      { key: 'id', label: 'رقم التذكرة' },
      { key: 'source', label: 'مصدر الوزن' }
    ];
    getWeightFields().filter(field => field.enabled !== false).forEach(field => {
      if (!options.some(option => option.key === field.key)) options.push({ key: field.key, label: field.label });
    });
    return options;
  }
  function ticketValue(record, key) {
    if (key === 'firstWeight' || key === 'secondWeight' || key === 'netWeight') return fmt(record[key]) + ' كجم';
    if (key === 'createdAt') return record.createdAt ? stamp(new Date(record.createdAt)) : '—';
    if (key === 'customerType') return record.customerType === 'company' ? 'شركة' : 'عميل';
    if (key === 'id') return record.id || '—';
    const value = Object.prototype.hasOwnProperty.call(record, key)
      ? record[key]
      : record.customFields?.[key];
    if (value === undefined || value === null || value === '' || value === '—') return '—';
    const weightField = getWeightFields().find(field => field.key === key);
    if (weightField?.type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(String(value))) {
      const [year, month, day] = String(value).split('-').map(Number);
      return new Date(year, month - 1, day).toLocaleDateString('ar-EG');
    }
    return String(value);
  }
  function moveCustomTicketFieldsBeforeNet() {
    const customKeys = new Set(getWeightFields()
      .filter(field => !field.system && !field.builtin)
      .map(field => field.key));
    if (!customKeys.size) return false;

    const ticketFields = getTicketFields();
    const existingCustomTicketFields = ticketFields.filter(field =>
      field.kind !== 'text' && customKeys.has(field.key)
    );
    if (!existingCustomTicketFields.length) return false;

    const remainingFields = ticketFields.filter(field =>
      field.kind === 'text' || !customKeys.has(field.key)
    );
    const netIndex = remainingFields.findIndex(field =>
      field.kind !== 'text' && field.key === 'netWeight'
    );
    const insertAt = netIndex >= 0 ? netIndex : remainingFields.length;
    remainingFields.splice(insertAt, 0, ...existingCustomTicketFields);

    const changed = remainingFields.some((field, index) => field !== ticketFields[index]);
    if (changed) settings.ticketFields = remainingFields;
    return changed;
  }

  function removeOperatorNameFromTicket() {
    const ticketFields = getTicketFields();
    const remainingFields = ticketFields.filter(field =>
      field.kind === 'text' || field.key !== 'createdByUserName'
    );
    if (remainingFields.length === ticketFields.length) return false;
    settings.ticketFields = remainingFields;
    return true;
  }

  function persistLayoutSettings(message = 'تم حفظ إعدادات الوزن والبون') {
    settings.weightFields = getWeightFields();
    settings.ticketFields = getTicketFields();
    settings.ticketHeaderColumns = getTicketHeaderColumns();
    writeJSON(SETTINGS_KEY, settings);
    renderConfiguredWeightForms();
    renderLayoutEditors();
    if (message) showToast(message);
  }
  function renderWeightFieldEditor() {
    const host = $('weightFieldEditor');
    if (!host) return;
    const fields = getWeightFields();
    if (!fields.length) {
      host.innerHTML = '<div class="layout-empty-state">لا توجد خانات في نموذج الوزن. أضف خانة جديدة من الأسفل.</div>';
      return;
    }
    host.innerHTML = '<div class="layout-editor-grid">' + fields.map((field, index) =>
      '<div class="layout-editor-card">' +
        '<div class="layout-editor-card-top"><span class="layout-order">' + (index + 1) + '</span>' +
          '<label class="layout-position">رقم الترتيب<input type="number" min="' + (field.system ? 1 : 3) + '" max="' + fields.length + '" step="1" value="' + (index + 1) + '" data-weight-position="' + esc(field.id) + '"' + (field.system ? ' disabled title="ترتيب ثابت"' : '') + ' /></label>' +
        '</div>' +
        '<div class="layout-editor-main"><strong>' + esc(field.system ? 'حقل أساسي — مطلوب لحساب الوزن' : field.builtin ? 'حقل أساسي' : 'حقل مضاف') + '</strong>' +
          '<input type="text" maxlength="60" value="' + esc(field.label) + '" data-weight-label="' + esc(field.id) + '" aria-label="اسم الحقل" /></div>' +
        '<div class="layout-editor-card-bottom">' +
          (field.system ? '<span class="layout-protected-tag">ترتيب ثابت</span>' : '<label class="layout-enabled"><input type="checkbox" data-weight-enabled="' + esc(field.id) + '"' + (field.enabled !== false ? ' checked' : '') + ' /> ظاهر</label>') +
          '<button type="button" class="btn btn-danger-ghost" data-weight-delete="' + esc(field.id) + '"' + (field.system ? ' disabled' : '') + '>حذف</button>' +
        '</div>' +
      '</div>'
    ).join('') + '</div>';
  }
  function renderTicketFieldEditor() {
    const host = $('ticketFieldEditor');
    if (!host) return;
    const fields = getTicketFields();
    host.innerHTML = fields.length ? '<div class="layout-editor-grid">' + fields.map((field, index) => {
      const isText = field.kind === 'text';
      return '<div class="layout-editor-card">' +
        '<div class="layout-editor-card-top"><span class="layout-order">' + (index + 1) + '</span>' +
          '<label class="layout-position">رقم الترتيب<input type="number" min="1" max="' + fields.length + '" step="1" value="' + (index + 1) + '" data-ticket-position="' + esc(field.id) + '" /></label>' +
        '</div>' +
        '<div class="layout-editor-main"><strong>' + (isText ? 'نص ثابت في البون' : 'حقل من بيانات الوزن') + '</strong>' +
          '<input type="text" maxlength="100" value="' + esc(field.label || '') + '" data-ticket-label="' + esc(field.id) + '" aria-label="اسم أو عنوان الحقل" />' +
        '</div>' +
        '<div class="layout-editor-card-bottom"><span class="layout-card-hint">' + (isText ? 'نص مخصص' : 'مرتبط ببيانات الوزن') + '</span>' +
          '<button type="button" class="btn btn-danger-ghost" data-ticket-delete="' + esc(field.id) + '">حذف</button>' +
        '</div>' +
      '</div>';
    }).join('') + '</div>' : '<div class="layout-empty-state">البون فارغ. أضف حقولًا من بيانات الوزن أو أضف نصًا ثابتًا.</div>';
    const select = $('ticketAddFieldSelect');
    if (select) {
      const alreadyAdded = new Set(fields.filter(field => field.kind !== 'text').map(field => field.key));
      const available = availableTicketFieldOptions().filter(option => !alreadyAdded.has(option.key));
      select.innerHTML = '<option value="">اختر خانة من بيانات الوزن</option>' +
        available.map(option => '<option value="' + esc(option.key) + '">' + esc(option.label) + '</option>').join('');
      $('addTicketFieldButton').disabled = !available.length;
    }
  }
  function renderTicketHeaderEditor() {
    const host = $('ticketHeaderEditor');
    if (!host) return;
    const columns = getTicketHeaderColumns();
    const definitions = [
      { key: 'right', title: 'اليمين' },
      { key: 'center', title: 'الوسط' },
      { key: 'left', title: 'الشمال' }
    ];
    host.innerHTML = definitions.map(column =>
      '<div class="ticket-header-editor-column" dir="rtl">' +
        '<h4>' + column.title + '</h4>' +
        columns[column.key].map((label, index) =>
          '<div class="ticket-header-editor-row">' +
            '<span>' + (index + 1) + '</span>' +
            '<input type="text" maxlength="100" value="' + esc(label) + '" data-ticket-header-label="' + column.key + '" data-ticket-header-index="' + index + '" aria-label="الخانة ' + (index + 1) + ' - ' + column.title + '" placeholder="اكتب النص هنا" />' +
            '<button type="button" class="btn btn-danger-ghost" data-ticket-header-delete="' + column.key + '" data-ticket-header-index="' + index + '">حذف</button>' +
          '</div>'
        ).join('') +
      '</div>'
    ).join('');
  }
  function renderLayoutEditors() {
    renderWeightFieldEditor();
    renderTicketHeaderEditor();
    renderTicketFieldEditor();
  }
  function moveEditorItem(items, id, direction) {
    const index = items.findIndex(item => item.id === id);
    const next = index + (direction === 'up' ? -1 : 1);
    if (index < 0 || next < 0 || next >= items.length) return false;
    [items[index], items[next]] = [items[next], items[index]];
    return true;
  }
  function moveItemToPosition(items, id, requestedPosition, minimumPosition = 1) {
    const index = items.findIndex(item => item.id === id);
    if (index < 0) return false;
    const maxPosition = items.length;
    const position = Math.max(minimumPosition, Math.min(maxPosition, Math.round(Number(requestedPosition) || index + 1)));
    const target = position - 1;
    if (target === index) return false;
    const [item] = items.splice(index, 1);
    items.splice(target, 0, item);
    return true;
  }
  function showLayoutTab(tab) {
    const weightActive = tab !== 'ticket';
    $('weightLayoutPanel').hidden = !weightActive;
    $('ticketLayoutPanel').hidden = weightActive;
    document.querySelectorAll('[data-layout-tab]').forEach(button => {
      button.classList.toggle('active', button.dataset.layoutTab === (weightActive ? 'weight' : 'ticket'));
    });
  }
  function addWeightField() {
    const label = $('newWeightFieldName').value.trim();
    if (!label) {
      showToast('اكتب اسم الخانة الجديدة أولًا');
      $('newWeightFieldName').focus();
      return;
    }
    const id = 'custom_' + Math.random().toString(36).slice(2, 9);
    const selectedType = $('newWeightFieldType').value;
    const type = ['text', 'number', 'date', 'time'].includes(selectedType) ? selectedType : 'text';
    const newField = { id, key: id, label, placeholder: label, type, enabled: true, builtin: false };
    getWeightFields().push(newField);

    // Keep previously-added custom fields before net weight, and insert this field
    // immediately after the other custom fields so net weight remains the final ticket field.
    moveCustomTicketFieldsBeforeNet();
    const ticketFields = getTicketFields();
    if (!ticketFields.some(field => field.kind !== 'text' && field.key === id)) {
      const netIndex = ticketFields.findIndex(field =>
        field.kind !== 'text' && field.key === 'netWeight'
      );
      const insertAt = netIndex >= 0 ? netIndex : ticketFields.length;
      ticketFields.splice(insertAt, 0, { id: 'ticket_' + id, kind: 'field', key: id, label });
    }
    $('newWeightFieldName').value = '';
    persistLayoutSettings('تمت إضافة الخانة إلى الوزن والبون تلقائيًا');
  }
  function addTicketField() {
    const key = $('ticketAddFieldSelect').value;
    if (!key) {
      showToast('اختر خانة من بيانات الوزن أولًا');
      return;
    }
    if (getTicketFields().some(field => field.kind !== 'text' && field.key === key)) {
      showToast('هذه الخانة موجودة بالفعل في البون');
      return;
    }
    const option = availableTicketFieldOptions().find(item => item.key === key);
    if (!option) return;
    getTicketFields().push({ id: 'ticket_' + key, kind: 'field', key, label: option.label });
    persistLayoutSettings('تمت إضافة الخانة إلى البون');
    showLayoutTab('ticket');
  }
  function addTicketStaticText() {
    const value = $('newTicketStaticText').value.trim();
    if (!value) {
      showToast('اكتب النص الذي تريد إضافته للبون');
      $('newTicketStaticText').focus();
      return;
    }
    getTicketFields().push({ id: 'ticket_text_' + Math.random().toString(36).slice(2, 8), kind: 'text', label: value });
    $('newTicketStaticText').value = '';
    persistLayoutSettings('تمت إضافة النص إلى البون');
    showLayoutTab('ticket');
  }
  function handleLayoutEditorClick(event) {
    const headerDelete = event.target.closest('[data-ticket-header-delete]');
    if (headerDelete) {
      const column = headerDelete.dataset.ticketHeaderDelete;
      const index = Number(headerDelete.dataset.ticketHeaderIndex);
      if (['right', 'center', 'left'].includes(column) && Number.isInteger(index) && index >= 0 && index < 3) {
        getTicketHeaderColumns()[column][index] = '';
        persistLayoutSettings('تم حذف السطر من رأس البون');
        showLayoutTab('ticket');
      }
      return;
    }
    const weightDelete = event.target.closest('[data-weight-delete]');
    if (weightDelete) {
      const target = getWeightFields().find(field => field.id === weightDelete.dataset.weightDelete);
      if (target?.system) return;
      if (!target) return;
      settings.weightFields = getWeightFields().filter(field => field.id !== weightDelete.dataset.weightDelete);
      settings.ticketFields = getTicketFields().filter(ticketField =>
        ticketField.kind === 'text' || ticketField.key !== target.key
      );
      persistLayoutSettings('تم حذف الخانة من الوزن والبون معًا');
      return;
    }
    const ticketDelete = event.target.closest('[data-ticket-delete]');
    if (ticketDelete) {
      settings.ticketFields = getTicketFields().filter(field => field.id !== ticketDelete.dataset.ticketDelete);
      persistLayoutSettings('تم حذف الخانة من البون فقط');
      showLayoutTab('ticket');
    }
  }

  function saveRecords() { writeJSON(STORAGE_KEY, records); renderAll(); }
  function fmt(value) { return Number(value || 0).toLocaleString('en-US'); }
  function now() { return new Date(); }
  function stamp(date = now()) { return date.toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' }); }
  function dateKey(date) { return date.toISOString().slice(0,10); }
  function ticketNo() {
    if (desktop && window.desktopBridge?.nextTicketId) {
      const nextId = window.desktopBridge.nextTicketId();
      if (nextId) return String(nextId);
    }
    let id;
    do {
      id = String(Math.floor(100 + Math.random() * 9900));
    } while (records.some(record => String(record.id) === id));
    return id;
  }
  function showToast(message) {
    const toast = $('toast'); toast.textContent = message; toast.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => toast.classList.remove('show'), 2800);
  }
  function setWeight(value) {
    liveWeight = Math.max(0, Math.min(CAPACITY, Math.round(Number(value) * 100) / 100));
    $('liveWeight').innerHTML = fmt(liveWeight) + '<span>كجم</span>';
    $('weightSourceLabel').textContent = activeWeightSource === 'serial' ? 'قراءة من الميزان' : activeWeightSource === 'manual' ? 'إدخال يدوي' : 'بانتظار القراءة';
    const percent = liveWeight / CAPACITY * 100;
    $('capacityFill').style.width = percent + '%';
    $('capacityPercent').textContent = percent.toFixed(2) + '% من السعة';
    if (percent >= 95) $('capacityFill').style.background = 'linear-gradient(90deg,#d58a3d,#f0b54e)';
    else $('capacityFill').style.background = 'linear-gradient(90deg,#159b92,#52e0ce)';
  }
  function setStability(value) {
    isStable = value;
    const el = $('stableIndicator');
    el.classList.toggle('unstable', !isStable);
    el.innerHTML = '<i></i> ' + (isStable ? 'وزن مستقر' : 'الوزن متغير');

  }
  function capture() {
    if (ticketSaved) {
      $('formMessage').textContent = 'تم حفظ العملية بالفعل. اضغط «عملية جديدة» لبدء تذكرة أخرى.';
      return;
    }
    const firstRaw = $('firstWeightInput').value.trim();
    const secondRaw = $('secondWeightInput').value.trim();
    if (!firstRaw) {
      $('formMessage').textContent = 'أدخل الوزن الأول.';
      $('firstWeightInput').focus();
      return;
    }
    if (!secondRaw) {
      $('formMessage').textContent = 'أدخل الوزن الثاني.';
      $('secondWeightInput').focus();
      return;
    }
    const firstWeight = Number(firstRaw);
    const secondWeight = Number(secondRaw);
    for (const [label, value, inputId] of [
      ['الأول', firstWeight, 'firstWeightInput'],
      ['الثاني', secondWeight, 'secondWeightInput']
    ]) {
      if (!Number.isFinite(value) || value < 0 || value > CAPACITY) {
        $('formMessage').textContent = 'أدخل الوزن ' + label + ' بقيمة صحيحة من 0 إلى 500,000 كجم.';
        $(inputId).focus();
        return;
      }
    }
    const enteredDetails = collectConfiguredWeightDetails('ticketDetailsFields');
    const plate = String(enteredDetails.plate || '').trim();
    if (isWeightFieldEnabled('plate') && !plate) {
      $('formMessage').textContent = 'اكتب رقم السيارة أولًا.';
      $('plateInput')?.focus();
      return;
    }
    const ticketDetails = mergeConfiguredWeightDetails(enteredDetails);
    const timestamp = now().toISOString();
    const acceptedFirstWeight = Math.round(firstWeight * 100) / 100;
    const acceptedSecondWeight = Math.round(secondWeight * 100) / 100;
    const record = {
      id: ticketNo(),
      ...ticketDetails,
      firstWeight: acceptedFirstWeight,
      secondWeight: acceptedSecondWeight,
      firstOriginalWeight: null,
      secondOriginalWeight: null,
      firstAdjusted: false,
      secondAdjusted: false,
      firstSource: 'manual',
      secondSource: 'manual',
      netWeight: Math.round(Math.abs(acceptedFirstWeight - acceptedSecondWeight) * 100) / 100,
      firstTime: timestamp,
      secondTime: timestamp,
      createdAt: timestamp,
      createdByUserId: activeUser?.id || null,
      createdByUserName: activeUser?.displayName || '',
      createdByUsername: activeUser?.username || '',
      source: 'إدخال يدوي'
    };
    records.unshift(record);
    activeRecord = record;
    ticketSaved = true;
    saveRecords();
    $('formMessage').textContent = 'تم حفظ العملية وإصدار البون بنجاح.';
    $('captureWeight').textContent = 'تم الحفظ';
    $('captureWeight').disabled = true;
    showToast('تم حفظ التذكرة');
    openTicket(record);
  }

  function localDateInputValue(value = now()) {
    const current = value instanceof Date ? value : new Date(value);
    return [
      current.getFullYear(),
      String(current.getMonth() + 1).padStart(2, '0'),
      String(current.getDate()).padStart(2, '0')
    ].join('-');
  }
  function localTimeInputValue(value = now()) {
    const current = value instanceof Date ? value : new Date(value);
    return [
      String(current.getHours()).padStart(2, '0'),
      String(current.getMinutes()).padStart(2, '0')
    ].join(':');
  }
  function optionalOperationTimestamp(dateValue, timeValue) {
    const current = now();
    const datePart = dateValue || localDateInputValue(current);
    const timePart = timeValue || localTimeInputValue(current);
    const operationDate = new Date(datePart + 'T' + timePart + ':00');
    return Number.isFinite(operationDate.getTime()) ? operationDate.toISOString() : null;
  }
  function setSupervisorModalDateTime(value = null) {
    if (!value) {
      $('supervisorRecordDate').value = '';
      $('supervisorRecordTime').value = '';
      return;
    }
    const current = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(current.getTime())) {
      $('supervisorRecordDate').value = '';
      $('supervisorRecordTime').value = '';
      return;
    }
    $('supervisorRecordDate').value = localDateInputValue(current);
    $('supervisorRecordTime').value = localTimeInputValue(current);
  }

  function openSupervisorAddModal() {
    if (activeUser?.role !== 'supervisor') return;
    editingSupervisorRecordId = null;
    $('supervisorAddForm').reset();
    renderConfiguredWeightForms();
    $('supervisorAddTitle').textContent = 'إضافة عملية وزن';
    $('supervisorSaveRecord').textContent = 'حفظ وإصدار البون';
    setSupervisorModalDateTime();
    updateSupervisorNetPreview();
    $('supervisorFormMessage').textContent = '';
    $('supervisorFirstWeight').focus();
  }

  function openSupervisorEditModal(recordId) {
    if (activeUser?.role !== 'supervisor') return;
    switchView('dashboard');
    const record = records.find(item => String(item.id) === String(recordId));
    if (!record) {
      showToast('السجل المطلوب غير موجود.');
      return;
    }
    editingSupervisorRecordId = String(record.id);
    $('supervisorAddForm').reset();
    $('supervisorAddTitle').textContent = 'تعديل سجل الوزن رقم ' + record.id;
    $('supervisorSaveRecord').textContent = 'حفظ التعديلات وإصدار البون';
    $('supervisorFirstWeight').value = record.firstWeight ?? '';
    $('supervisorSecondWeight').value = record.secondWeight ?? '';
    renderConfiguredWeightForms(record);
    setSupervisorModalDateTime(record.createdAt || now());
    updateSupervisorNetPreview();
    $('supervisorFormMessage').textContent = 'عدّل البيانات المطلوبة ثم احفظ لإعادة إصدار البون وتحديث Excel.';
    $('supervisorFirstWeight').focus();
  }

  function closeSupervisorAddModal() {
    editingSupervisorRecordId = null;
    $('supervisorAddForm').reset();
    renderConfiguredWeightForms();
    setSupervisorModalDateTime();
    updateSupervisorNetPreview();
    $('supervisorFormMessage').textContent = '';
    $('supervisorAddTitle').textContent = 'تسجيل عملية وزن';
    $('supervisorSaveRecord').textContent = 'حفظ وإصدار البون';
  }

  function updateSupervisorNetPreview() {
    const firstRaw = $('supervisorFirstWeight').value.trim();
    const secondRaw = $('supervisorSecondWeight').value.trim();
    const first = Number(firstRaw);
    const second = Number(secondRaw);
    const valid = Boolean(firstRaw && secondRaw) &&
      Number.isFinite(first) && Number.isFinite(second) &&
      first >= 0 && second >= 0 && first <= CAPACITY && second <= CAPACITY;
    $('supervisorNetCaptureBox').hidden = !valid;
    $('supervisorNetWeight').textContent = valid
      ? fmt(Math.round(Math.abs(first - second) * 100) / 100) + ' كجم'
      : '—';
  }

  async function captureSupervisorRecord() {
    const message = $('supervisorFormMessage');
    const firstRaw = $('supervisorFirstWeight').value.trim();
    const secondRaw = $('supervisorSecondWeight').value.trim();
    if (!firstRaw || !secondRaw) {
      message.textContent = 'أدخل الوزنة الأولى والثانية.';
      return;
    }
    const firstWeight = Number(firstRaw);
    const secondWeight = Number(secondRaw);
    for (const [label, value, inputId] of [
      ['الأولى', firstWeight, 'supervisorFirstWeight'],
      ['الثانية', secondWeight, 'supervisorSecondWeight']
    ]) {
      if (!Number.isFinite(value) || value < 0 || value > CAPACITY) {
        message.textContent = 'أدخل الوزنة ' + label + ' بقيمة صحيحة من 0 إلى 500,000 كجم.';
        $(inputId).focus();
        return;
      }
    }
    const enteredDetails = collectConfiguredWeightDetails('supervisorTicketDetailsFields');
    const plate = String(enteredDetails.plate || '').trim();
    if (isWeightFieldEnabled('plate') && !plate) {
      message.textContent = 'اكتب رقم السيارة أولًا.';
      $('supervisorPlate')?.focus();
      return;
    }
    const dateValue = $('supervisorRecordDate').value;
    const timeValue = $('supervisorRecordTime').value;
    const timestamp = optionalOperationTimestamp(dateValue, timeValue);
    if (!timestamp) {
      message.textContent = 'راجع التاريخ أو الوقت المدخل.';
      return;
    }
    const acceptedFirstWeight = Math.round(firstWeight * 100) / 100;
    const acceptedSecondWeight = Math.round(secondWeight * 100) / 100;
    const isEditing = Boolean(editingSupervisorRecordId);
    const existingRecord = isEditing
      ? records.find(item => String(item.id) === String(editingSupervisorRecordId))
      : null;
    if (isEditing && !existingRecord) {
      message.textContent = 'السجل المطلوب تعديله غير موجود. أغلق النافذة وحدّث السجلات.';
      return;
    }
    const recordDetails = mergeConfiguredWeightDetails(enteredDetails, existingRecord);
    const record = {
      ...(existingRecord || {}),
      ...recordDetails,
      id: existingRecord?.id || ticketNo(),
      firstWeight: acceptedFirstWeight,
      secondWeight: acceptedSecondWeight,
      netWeight: Math.round(Math.abs(acceptedFirstWeight - acceptedSecondWeight) * 100) / 100,
      firstTime: timestamp,
      secondTime: timestamp,
      createdAt: timestamp,
      createdByUserId: existingRecord?.createdByUserId || activeUser?.id || null,
      createdByUserName: existingRecord?.createdByUserName || activeUser?.displayName || '',
      createdByUsername: existingRecord?.createdByUsername || activeUser?.username || activeUser?.email || '',
      source: existingRecord?.source || 'إضافة المشرف'
    };
    const submit = $('supervisorSaveRecord');
    submit.disabled = true;
    message.textContent = isEditing ? 'جارٍ حفظ التعديلات وتحديث Excel...' : 'جارٍ حفظ العملية...';
    try {
      let savedRecord;
      let excelSync = null;
      if (isEditing) {
        const result = await window.desktopBridge.updateSupervisorRecord(record.id, record);
        savedRecord = result.record;
        excelSync = result.excelSync || null;
      } else {
        savedRecord = await window.desktopBridge.addSupervisorRecord(record);
      }
      records = readJSON(STORAGE_KEY, []);
      activeRecord = savedRecord;
      renderAll();
      closeSupervisorAddModal();
      $('supervisorAddForm').reset();
      if (isEditing && excelSync?.ok === false) {
        showToast('تم تعديل السجل وإصدار البون، لكن تعذر تحديث ملف Excel');
      } else if (isEditing) {
        showToast('تم تعديل السجل وتحديث Excel وإصدار البون');
      } else {
        showToast('تم حفظ العملية وإصدار البون');
      }
      openTicket(savedRecord);
    } catch (error) {
      message.textContent = error.message || (isEditing ? 'تعذر تعديل السجل.' : 'تعذر حفظ العملية.');
    } finally {
      submit.disabled = false;
    }
  }

  function updateCaptureUI() {
    const firstRaw = $('firstWeightInput').value.trim();
    const secondRaw = $('secondWeightInput').value.trim();
    const first = Number(firstRaw);
    const second = Number(secondRaw);
    const valid = Boolean(firstRaw && secondRaw) &&
      Number.isFinite(first) && Number.isFinite(second) &&
      first >= 0 && second >= 0 && first <= CAPACITY && second <= CAPACITY;
    $('netCaptureBox').hidden = !valid;
    $('netWeight').textContent = valid
      ? fmt(Math.round(Math.abs(first - second) * 100) / 100) + ' كجم'
      : '—';
    if (!ticketSaved) {
      $('captureWeight').disabled = false;
      $('captureWeight').textContent = 'حفظ';
    }
  }
  function resetTicket() {
    ticketSaved = false;
    $('firstWeightInput').value = '';
    $('secondWeightInput').value = '';
    $('formMessage').textContent = '';
    $('ticketDetailsFields').querySelectorAll('input,select').forEach(input => {
      if (input.tagName === 'SELECT') input.selectedIndex = 0;
      else input.value = '';
    });
    updateCaptureUI();
    $('ticketDetailsFields').querySelector('input,select')?.focus();
  }
  function printTicketOnly() {
    const body = document.body;
    const cleanup = () => body.classList.remove('printing-ticket');

    body.classList.add('printing-ticket');
    window.addEventListener('afterprint', cleanup, { once: true });

    try {
      window.print();
    } catch (error) {
      window.removeEventListener('afterprint', cleanup);
      cleanup();
      showToast('تعذر فتح نافذة طباعة التذكرة.');
    }
  }

  function openTicket(record) {
    activeRecord = record;
    $('ticketContent').innerHTML = ticketMarkup(record);
    $('ticketModal').classList.add('open');
  }

  function printRecordTicket(recordId) {
    const record = records.find(item => String(item.id) === String(recordId));
    if (!record) { showToast('لم يتم العثور على العملية المطلوبة للطباعة'); return; }
    openTicket(record);
    window.addEventListener('afterprint', () => $('ticketModal').classList.remove('open'), { once: true });
    window.setTimeout(printTicketOnly, 80);
  }
  function normalizeTicketText(value) {
    return String(value ?? '')
      .replace(/[\u064B-\u065F\u0670]/g, '')
      .replace(/[أإآ]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/ة/g, 'ه')
      .replace(/\s+/g, ' ')
      .trim();
  }
  function isCityTicketField(field) {
    const label = normalizeTicketText(field.label);
    const key = normalizeTicketText(field.key);
    return key === 'city' || key === 'cityname' ||
      label === 'المدينة' || label === 'المدينه' ||
      label === 'مدينة السادات' || label === 'مدينه السادات';
  }
  function ticketMarkup(r) {
    const fields = getTicketFields().map(field => {
      if (field.kind !== 'text' && field.key === 'createdByUserName') return '';
      if (field.kind !== 'text' && !isWeightFieldVisibleByKey(field.key)) return '';
      if (isCityTicketField(field)) return '';
      if (field.kind === 'text') {
        const staticText = String(field.label || '');
        if (normalizeTicketText(staticText) === 'مدينه السادات') return '';
        return '<div class="ticket-location">' + esc(staticText.split(String.fromCharCode(10)).join('<br>')) + '</div>';
      }
      const value = ticketValue(r, field.key);
      if (normalizeTicketText(value) === 'مدينه السادات') return '';
      if (value === '—' || value === '') return '';
      if (field.key === 'netWeight') {
        return '<div class="ticket-net"><small>' + esc(field.label || 'صافي الحمولة') + '</small><strong>' + esc(value) + '</strong></div>';
      }
      return ticketField(field.label || field.key, value);
    }).join('');
    const headerColumns = getTicketHeaderColumns();
    const headerMarkup = ['right', 'center', 'left'].map(side => {
      const lines = headerColumns[side].filter(label => String(label || '').trim());
      if (!lines.length) return '<div class="ticket-header-column" data-align="' + side + '"></div>';
      return '<div class="ticket-header-column" data-align="' + side + '">' +
        lines.map(label => '<div class="ticket-location">' + esc(label) + '</div>').join('') +
      '</div>';
    }).join('');
    const hasHeaderText = ['right', 'center', 'left'].some(side => headerColumns[side].some(label => String(label || '').trim()));
    return '<div class="ticket-paper">' +
      (hasHeaderText ? '<div class="ticket-header-grid">' + headerMarkup + '</div>' : '') +
      '<div class="ticket-fields-grid">' + fields + '</div></div>';
  }
  function ticketField(label, value) { return '<div class="ticket-field"><small>'+esc(label)+'</small><strong>'+esc(String(value))+'</strong></div>'; }
  function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

  const explorerUsbVendors = {
    '1a86': 'QinHeng / CH340-CH341',
    '0403': 'FTDI',
    '067b': 'Prolific PL2303',
    '10c4': 'Silicon Labs CP210x',
    '2341': 'Arduino USB Serial',
    '2e8a': 'Raspberry Pi / RP2040',
    '1b4f': 'SparkFun USB Serial'
  };
  function explorerHexId(value) {
    if (value === undefined || value === null || value === '') return '—';
    const clean = typeof value === 'number' && Number.isFinite(value)
      ? Math.trunc(value).toString(16)
      : String(value).replace(/^0x/i, '').toLowerCase();
    return clean ? clean.padStart(4, '0') : '—';
  }
  function explorerPortVendor(port) {
    const vendorId = explorerHexId(port.vendorId);
    return explorerUsbVendors[vendorId] || port.manufacturer || (port.pnpId ? 'جهاز USB غير محدد' : 'منفذ تسلسلي');
  }
  function explorerPortType(port) {
    const vendorId = explorerHexId(port.vendorId);
    if (explorerUsbVendors[vendorId]) return 'USB-Serial';
    if (port.vendorId || port.productId || /USB/i.test(String(port.pnpId || ''))) return 'USB غير معروف';
    return 'Serial';
  }
  function saveDeviceExplorerState() {
    try {
      writeJSON(DEVICE_EXPLORER_KEY, {
        ports: deviceExplorerPorts,
        samples: deviceExplorerSamples,
        scanAt: deviceExplorerScanAt,
        lastProtocol: deviceExplorerLastProtocol
      });
    } catch (error) {
      const message = $('explorerCaptureMessage');
      if (message) message.textContent = 'تعذر حفظ سجل التشخيص محليًا: ' + (error?.message || String(error));
    }
  }
  function renderDeviceExplorerPorts() {
    const body = $('explorerPortsTable');
    if (!body) return;
    $('explorerPortCount').textContent = String(deviceExplorerPorts.length);
    $('explorerUsbCount').textContent = String(deviceExplorerPorts.filter(port => explorerPortType(port) === 'USB-Serial').length);
    $('explorerDeviceStatus').textContent = deviceExplorerPorts.length ? 'تم اكتشاف ' + deviceExplorerPorts.length + ' منفذ' : 'لا توجد منافذ';
    $('explorerLastScan').textContent = deviceExplorerScanAt
      ? 'آخر فحص: ' + stamp(new Date(deviceExplorerScanAt))
      : 'لم يتم إجراء فحص بعد.';
    if (!deviceExplorerPorts.some(port => port.path === deviceExplorerSelectedPath)) {
      deviceExplorerSelectedPath = deviceExplorerPorts[0]?.path || '';
    }
    if (!deviceExplorerPorts.length) {
      body.innerHTML = '<tr class="empty-row"><td colspan="6">لم يتم العثور على منفذ متاح. افحص الكابل وتعريف المحول ثم أعد الفحص.</td></tr>';
      renderDeviceExplorerSelected();
      return;
    }
    body.innerHTML = deviceExplorerPorts.map(port => {
      const path = String(port.path || 'Serial');
      const vendor = explorerPortVendor(port);
      const vid = explorerHexId(port.vendorId);
      const pid = explorerHexId(port.productId);
      const isSelected = path === deviceExplorerSelectedPath;
      const connected = Boolean(serialPort && serialPort.path === path && !serialPort.autoPending);
      const kind = explorerPortType(port);
      return '<tr class="' + (isSelected ? 'explorer-selected-row' : '') + '">' +
        '<td><button class="table-action explorer-select-port" type="button" data-explorer-port="' + esc(path) + '">' + esc(path) + '</button>' +
        (connected ? '<span class="explorer-subtext">اتصال الميزان الحالي</span>' : '') + '</td>' +
        '<td><span class="explorer-vendor">' + esc(vendor) + '</span><span class="explorer-subtext">' + esc(port.friendlyName || port.pnpId || 'لا يوجد وصف إضافي من نظام التشغيل') + '</span></td>' +
        '<td><span dir="ltr">' + esc(vid) + ' : ' + esc(pid) + '</span></td>' +
        '<td>' + esc(port.serialNumber || 'غير متاح') + '</td>' +
        '<td><span class="explorer-type-tag ' + (kind === 'USB-Serial' ? '' : 'unknown') + '">' + esc(kind) + '</span></td>' +
        '<td><button class="table-action" type="button" data-explorer-port="' + esc(path) + '">عرض</button></td>' +
        '</tr>';
    }).join('');
    renderDeviceExplorerSelected();
  }
  function renderDeviceExplorerSelected() {
    const host = $('explorerSelectedDevice');
    if (!host) return;
    const port = deviceExplorerPorts.find(item => item.path === deviceExplorerSelectedPath);
    if (!port) {
      host.innerHTML = '<div class="explorer-empty-state"><div class="explorer-empty-icon">⌁</div><strong>لم يتم اختيار جهاز</strong><span>نفّذ الفحص ثم اختر أحد المنافذ من الجدول.</span></div>';
      $('explorerSelectedBadge').textContent = 'لا يوجد تحديد';
      return;
    }
    const connected = Boolean(serialPort && serialPort.path === port.path && !serialPort.autoPending);
    $('explorerSelectedBadge').textContent = connected ? 'متصل حاليًا' : 'منفذ مكتشف';
    host.innerHTML = [
      ['المنفذ', port.path || 'غير معروف'],
      ['الشركة / الشريحة', explorerPortVendor(port)],
      ['معرّف VID', explorerHexId(port.vendorId)],
      ['معرّف PID', explorerHexId(port.productId)],
      ['الرقم التسلسلي', port.serialNumber || 'غير متاح'],
      ['معرّف PnP', port.pnpId || 'غير متاح'],
      ['موقع الجهاز', port.locationId || 'غير متاح'],
      ['الحالة', connected ? 'اتصال مستخدم حاليًا' : 'مكتشف — ليس بالضرورة متصلًا بالمؤشر']
    ].map(item => '<div><small>' + esc(item[0]) + '</small><strong>' + esc(String(item[1])) + '</strong></div>').join('');
  }
  function renderDeviceExplorerProtocol() {
    const info = deviceExplorerLastProtocol;
    if (!info) {
      $('explorerProtocolName').textContent = 'لم يتم التعرف عليه بعد';
      $('explorerProtocolDescription').textContent = 'يلزم استقبال بيانات فعلية من مؤشر الميزان قبل تحديد تنسيق الرسائل.';
      $('explorerProtocolBadge').textContent = 'لم تصل بيانات';
      $('explorerProtocolConfidence').textContent = '—';
      $('explorerProtocolWeight').textContent = '—';
      $('explorerProtocolPort').textContent = '—';
      return;
    }
    $('explorerProtocolName').textContent = info.name;
    $('explorerProtocolDescription').textContent = info.description;
    $('explorerProtocolBadge').textContent = info.confidence;
    $('explorerProtocolConfidence').textContent = info.confidence;
    $('explorerProtocolWeight').textContent = info.weight == null ? 'لا توجد قراءة' : fmt(info.weight) + ' كجم';
    $('explorerProtocolPort').textContent = info.port || 'غير معروف';
  }
  function renderDeviceExplorerSamples() {
    $('explorerSampleCount').textContent = String(deviceExplorerSamples.length);
    const body = $('explorerSamplesTable');
    if (!body) return;
    if (!deviceExplorerSamples.length) {
      body.innerHTML = '<tr class="empty-row"><td colspan="6">لم يتم تسجيل عينات بعد.</td></tr>';
    } else {
      body.innerHTML = deviceExplorerSamples.slice(-35).reverse().map(sample => {
        const time = sample.at ? stamp(new Date(sample.at)) : '—';
        const config = sample.config ? sample.config.baudRate + ' / ' + sample.config.dataBits + sample.config.parity + sample.config.stopBits : 'غير محدد';
        return '<tr><td>' + esc(time) + '</td><td>' + esc(sample.port || '—') + '</td><td><span dir="ltr">' + esc(config) + '</span></td><td>' + esc(sample.protocol || 'غير معروف') + '</td><td>' + (sample.weight == null ? '—' : esc(fmt(sample.weight)) + ' كجم') + '</td><td title="' + esc(sample.raw || '') + '">' + esc(sample.preview || '') + '</td></tr>';
      }).join('');
    }
    const last = deviceExplorerSamples[deviceExplorerSamples.length - 1];
    if (last) {
      const hexPreview = last.hex ? last.hex.match(/.{1,2}/g).slice(0, 160).join(' ') : 'غير متاح';
      $('explorerRawPreview').textContent = (last.readable || 'وصلت بيانات غير قابلة للعرض النصي.') + '\\nHEX: ' + hexPreview;
      $('explorerRawSize').textContent = (last.rawLength || 0) + ' بايت';
    } else {
      $('explorerRawPreview').textContent = 'لا توجد بيانات مستقبلة حتى الآن.';
      $('explorerRawSize').textContent = '0 حرف';
    }
    renderDeviceExplorerProtocol();
  }
  function renderDeviceExplorerCaptureStatus() {
    $('explorerCaptureStatus').textContent = deviceExplorerCaptureActive ? 'يسجل الآن' : 'متوقف';
    $('explorerCaptureStatus').classList.toggle('is-active', deviceExplorerCaptureActive);
    $('explorerCaptureHint').textContent = deviceExplorerCaptureActive ? 'تُحفظ البيانات الواردة' : 'لا يتم تسجيل بيانات حاليًا';
    $('explorerCaptureStart').disabled = deviceExplorerCaptureActive;
    $('explorerCaptureStop').disabled = !deviceExplorerCaptureActive;
    if (deviceExplorerCaptureActive) {
      $('explorerCaptureMessage').textContent = (serialPort || autoScanRunning)
        ? 'التسجيل نشط. كل البيانات الواردة من محاولة الاتصال الحالية تُضاف إلى سجل التشخيص.'
        : 'التسجيل في وضع الانتظار. اذهب إلى «الاتصال بالأجهزة» وشغّل البحث التلقائي أو الاتصال اليدوي لبدء استقبال العينات.';
    }
  }
  function classifyExplorerProtocol(raw, latestChunk = raw) {
    const data = String(raw || '');
    const current = String(latestChunk || '');
    const stx = String.fromCharCode(0x02);
    const etx = String.fromCharCode(0x03);
    const extracted = extractYaohuaA9Frames(data);
    for (const frame of extracted.frames) {
      const value = parseYaohuaA9Frame(frame);
      if (value !== null) {
        return { name: 'YAOHUA XK3190-A9 / A9+', description: 'إطار بطول 12 بايت مع STX وETX وفحص XOR؛ تم التحقق من إطار وزن مطابق.', confidence: 'مرتفع — توقيع إطار مطابق', weight: value };
      }
    }
    if (data.includes(stx) && data.includes(etx)) {
      const frames = data.split(etx).filter(frame => frame.includes(stx));
      const latestFrame = frames[frames.length - 1] || data;
      const inner = latestFrame.slice(latestFrame.indexOf(stx) + 1).replace(/[\x00-\x1f]/g, ' ').trim();
      const value = parseSerialWeight(inner);
      return { name: 'إطار STX / ETX', description: value === null ? 'تم رصد علامات بداية ونهاية إطار، لكن لم يتم استخراج رقم وزن صالح.' : 'تم رصد إطار STX/ETX يحتوي على قيمة رقمية قابلة للقراءة. هذا وصف للتنسيق وليس اسم شركة محددًا.', confidence: value === null ? 'مبدئي — إطار غير مكتمل' : 'متوسط — تنسيق إطار معروف', weight: value };
    }
    const completeLines = data.split(/[\r\n]+/).map(line => line.trim()).filter(Boolean);
    let value = null;
    for (let index = completeLines.length - 1; index >= 0 && value === null; index--) {
      value = parseSerialWeight(completeLines[index]);
    }
    const currentClean = current.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, ' ').trim();
    if (value === null && !/[\r\n]/.test(data)) value = parseSerialWeight(currentClean);
    if (value !== null && /[\r\n]/.test(data)) {
      return { name: 'ASCII نصي — CR / LF', description: 'بيانات نصية تحتوي على رقم وزن وفواصل أسطر. هذا تنسيق شائع، ولا يحدد الشركة المصنعة للمؤشر.', confidence: 'متوسط — نمط نصي قابل للقراءة', weight: value };
    }
    if (value !== null) {
      return { name: 'ASCII Continuous Stream', description: 'تدفق نصي مستمر يحتوي على قيمة رقمية. يلزم تجميع عدة عينات ومقارنة توقيت الرسائل للتأكد.', confidence: 'مبدئي — عينة رقمية واحدة', weight: value };
    }
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(data)) {
      return { name: 'بيانات ثنائية / بروتوكول غير معروف', description: 'تم استقبال محارف تحكم أو بيانات غير نصية. تم حفظ العينة الخام للمراجعة، ولا يمكن تسمية البروتوكول بدقة من هذه العينة وحدها.', confidence: 'غير معروف', weight: null };
    }
    return { name: 'بروتوكول غير معروف', description: 'وصلت بيانات، لكن شكلها لا يطابق التنسيقات النصية والإطارات المعروفة حاليًا. تم حفظ العينة كما وردت.', confidence: 'غير معروف — يحتاج تحليل', weight: null };
  }
  function explorerReadableData(data) {
    return String(data || '').replace(/\r/g, '\\r').replace(/\n/g, '\\n\n').replace(/\t/g, '\\t')
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, ch => '\\x' + (ch.charCodeAt(0) & 255).toString(16).padStart(2, '0'));
  }
  function recordDeviceExplorerData(data) {
    if (!deviceExplorerCaptureActive) return;
    const payload = data && typeof data === 'object' ? data : { text: String(data ?? '') };
    const raw = String(payload.text ?? '');
    if (!raw && !payload.hex && !payload.base64) return;
    deviceExplorerRawBuffer = (deviceExplorerRawBuffer + raw).slice(-2048);
    const detected = classifyExplorerProtocol(deviceExplorerRawBuffer, raw);
    const weight = detected.weight;
    const config = deviceExplorerCurrentConfig || {
      baudRate: Number($('serialBaud')?.value || 0),
      dataBits: Number($('serialDataBits')?.value || 8),
      parity: $('serialParity')?.value || 'none',
      stopBits: Number($('serialStopBits')?.value || 1)
    };
    const portPath = deviceExplorerCurrentConfig?.path || serialPort?.path || $('serialDevice')?.value || 'COM غير محدد';
    const preview = explorerReadableData(raw).slice(0, 220);
    const sample = {
      at: new Date().toISOString(),
      port: portPath,
      config: { baudRate: config.baudRate, dataBits: config.dataBits, parity: config.parity, stopBits: config.stopBits },
      protocol: detected.name,
      confidence: detected.confidence,
      weight,
      rawLength: Number(payload.byteLength ?? raw.length),
      raw: raw.slice(0, 1500),
      hex: String(payload.hex || ''),
      base64: String(payload.base64 || ''),
      readable: explorerReadableData(raw).slice(0, 1200),
      preview
    };
    deviceExplorerSamples.push(sample);
    if (deviceExplorerSamples.length > 2000) deviceExplorerSamples.splice(0, deviceExplorerSamples.length - 2000);
    deviceExplorerLastProtocol = { ...detected, port: portPath };
    deviceExplorerSaveCounter++;
    if (deviceExplorerSaveCounter >= 5) {
      deviceExplorerSaveCounter = 0;
      saveDeviceExplorerState();
    }
    if ($('view-devices')?.classList.contains('active')) renderDeviceExplorerSamples();
  }
  async function refreshDeviceExplorerPorts(showMessage = true) {
    const status = $('explorerDeviceStatus');
    if (!status) return;
    status.textContent = 'جارٍ فحص المنافذ...';
    try {
      let ports = [];
      if (desktop && window.desktopBridge?.listSerialPorts) {
        ports = await window.desktopBridge.listSerialPorts();
      } else if (navigator.serial?.getPorts) {
        const browserPorts = await navigator.serial.getPorts();
        ports = browserPorts.map((port, index) => {
          const info = port.getInfo ? port.getInfo() : {};
          return { path: 'منفذ متاح للمتصفح ' + (index + 1), vendorId: info.usbVendorId, productId: info.usbProductId, manufacturer: 'USB Serial (Web Serial)' };
        });
      } else {
        deviceExplorerPorts = [];
        status.textContent = 'اكتشاف المنافذ متاح في نسخة Windows';
        $('explorerRuntimeStatus').textContent = 'نسخة الويب';
        renderDeviceExplorerPorts();
        $('explorerCaptureMessage').textContent = 'المتصفح لا يتيح قائمة المنافذ تلقائيًا. استخدم نسخة Windows لتشخيص أجهزة USB وCOM دون طلب صلاحيات منفصلة لكل جهاز.';
        return;
      }
      deviceExplorerPorts = ports.map(port => ({
        path: String(port.path || 'Serial'),
        manufacturer: port.manufacturer || '',
        vendorId: port.vendorId || '',
        productId: port.productId || '',
        serialNumber: port.serialNumber || '',
        pnpId: port.pnpId || '',
        locationId: port.locationId || '',
        friendlyName: port.friendlyName || ''
      }));
      deviceExplorerScanAt = new Date().toISOString();
      saveDeviceExplorerState();
      $('explorerRuntimeStatus').textContent = desktop ? 'نسخة Windows Desktop' : 'Web Serial';
      renderDeviceExplorerPorts();
      if (showMessage) {
        $('explorerCaptureMessage').textContent = deviceExplorerPorts.length
          ? 'اكتمل الفحص. اختر منفذًا لمراجعة بياناته، ثم ابدأ تسجيل البيانات قبل تشغيل البحث التلقائي من صفحة الاتصال.'
          : 'لم يظهر أي منفذ COM/Serial. هذا لا يمنع تشغيل البرنامج أو تسجيل الوزن يدويًا.';
      }
    } catch (error) {
      status.textContent = 'تعذر فحص المنافذ';
      $('explorerCaptureMessage').textContent = 'حدث خطأ أثناء فحص الأجهزة: ' + (error?.message || String(error));
    }
  }
  function exportDeviceExplorerReport() {
    const report = {
      application: 'Weighbridge 120T',
      generatedAt: new Date().toISOString(),
      runtime: desktop ? 'Windows Desktop' : 'Web',
      lastScanAt: deviceExplorerScanAt,
      detectedPorts: deviceExplorerPorts,
      lastProtocolDetection: deviceExplorerLastProtocol,
      capturedSamples: deviceExplorerSamples,
      note: 'USB vendor/chipset identity does not by itself prove the scale indicator protocol. Windows samples include the UTF-8 text and original serial bytes as HEX/Base64; Web Serial samples include the bytes exposed by the browser.'
    };
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'weighbridge-device-diagnostic-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json';
    anchor.click();
    URL.revokeObjectURL(url);
    showToast('تم تجهيز تقرير تشخيص الأجهزة والبروتوكول');
  }
  function startDeviceExplorerCapture() {
    deviceExplorerCaptureActive = true;
    deviceExplorerRawBuffer = '';
    renderDeviceExplorerCaptureStatus();
    $('explorerCaptureMessage').textContent = serialPort || autoScanRunning
      ? 'بدأ التسجيل من الاتصال الحالي. يتم حفظ العينات الواردة بالتتابع.'
      : 'تم تفعيل وضع الانتظار. انتقل إلى «الاتصال بالأجهزة» وشغّل البحث التلقائي أو الاتصال اليدوي؛ المستكشف سيسجل كل عينة واردة دون تغيير منطق الاتصال.';
  }
  function stopDeviceExplorerCapture() {
    deviceExplorerCaptureActive = false;
    deviceExplorerSaveCounter = 0;
    saveDeviceExplorerState();
    renderDeviceExplorerCaptureStatus();
    $('explorerCaptureMessage').textContent = 'تم إيقاف التسجيل وحفظ العينات المسجلة محليًا. يمكنك تصدير تقرير التشخيص لإرساله للمراجعة.';
  }
  function renderDeviceExplorer() {
    renderDeviceExplorerPorts();
    renderDeviceExplorerSamples();
    renderDeviceExplorerCaptureStatus();
  }

  function rowMarkup(r, detailed = false) {
    const movement = esc(r.movementType || '—');
    const editAction = activeUser?.role === 'supervisor'
      ? '<button class="table-action" data-edit-record="'+esc(r.id)+'">تعديل</button>'
      : '';
    const deleteAction = activeUser?.role === 'supervisor'
      ? ''
      : '<button class="table-action delete-row-action" data-delete-record="'+esc(r.id)+'">حذف</button>';
    const cells = detailed
      ? '<td>'+esc(r.plate || '—')+'</td><td>'+esc(r.trailer || '—')+'</td>' +
        '<td>'+fmt(r.firstWeight)+'</td><td>'+fmt(r.secondWeight)+'</td>' +
        '<td><strong class="net-cell">'+fmt(r.netWeight)+'</strong></td><td>'+stamp(new Date(r.createdAt))+'</td><td>'+movement+'</td>' +
        '<td><div class="table-actions">'+editAction+'<button class="table-action" data-ticket="'+esc(r.id)+'">التذكرة</button><button class="table-action" data-export-ticket="'+esc(r.id)+'">تصدير Excel</button>'+deleteAction+'</div></td>'
      : '<td>'+movement+'</td><td>'+esc(r.plate || '—')+'</td><td>'+esc(r.trailer || '—')+'</td>' +
        '<td>'+esc(r.customer || '—')+'</td><td>'+esc(r.driver || '—')+'</td><td>'+esc(r.shipment || '—')+'</td>' +
        '<td><strong class="net-cell">'+fmt(r.netWeight)+'</strong></td><td>'+stamp(new Date(r.createdAt))+'</td>' +
        '<td><div class="table-actions"><button class="table-action" data-export-ticket="'+esc(r.id)+'">تصدير ملف Excel</button></div></td>';
    return '<tr>'+cells+'</tr>';
  }
  function searchRecords(query, sourceRecords = records) {
    const q = String(query || '').trim().toLocaleLowerCase('ar');
    if (!q) return sourceRecords.slice();
    return sourceRecords.filter(r => {
      const values = [
        r.id, r.movementType, r.plate, r.trailer, r.driver, r.customer, r.shipment, r.governorate, r.source, r.firstSource, r.secondSource,
        r.firstWeight, r.secondWeight, r.netWeight, r.firstOriginalWeight, r.secondOriginalWeight,
        r.createdAt, r.firstTime, r.secondTime, r.createdByUserName, r.createdByUsername,
        r.createdAt ? stamp(new Date(r.createdAt)) : '',
        r.firstTime ? stamp(new Date(r.firstTime)) : '',
        r.secondTime ? stamp(new Date(r.secondTime)) : ''
      ];
      return values.some(value => String(value ?? '').toLocaleLowerCase('ar').includes(q));
    });
  }
  function deleteRecord(id) {
    const record = records.find(r => r.id === id);
    if (!record) return;
    if (!confirm('هل تريد حذف التذكرة ' + record.id + ' للسيارة ' + record.plate + '؟')) return;
    records = records.filter(r => r.id !== id);
    if (activeRecord?.id === id) {
      activeRecord = null;
      $('ticketModal').classList.remove('open');
    }
    saveRecords();
    showToast('تم حذف التذكرة ' + id + ' وتحديث ملف Excel');
  }
  function deleteAllRecords() {
    if (!records.length) { showToast('لا توجد سجلات لحذفها'); return; }
    const count = records.length;
    const scopeText = activeUser?.role === 'operator' ? 'سجلات هذا المستخدم فقط' : 'جميع السجلات';
    if (!confirm('تحذير: سيتم حذف ' + scopeText + ' (' + count + ' عملية) نهائيًا. هل تريد المتابعة؟')) return;
    records = [];
    activeRecord = null;
    $('ticketModal').classList.remove('open');
    saveRecords();
    resetTicket();
    showToast('تم حذف جميع السجلات وتحديث ملف Excel');
  }
  function updateConnectionCard() {
    const isConnected = Boolean(serialPort && !serialPort.autoPending);
    const status = $('connectionSummary');
    const dot = $('connectionStatusDot');
    if (status) status.textContent = isConnected ? 'متصل' : 'غير متصل';
    if (dot) dot.className = 'connection-dot ' + (isConnected ? 'is-connected' : 'is-disconnected');
  }
  function renderAll() {
    const today = dateKey(now());
    const todays = records.filter(r => dateKey(new Date(r.createdAt)) === today);
    const todayNet = todays.reduce((sum,r)=>sum+r.netWeight,0);
    $('todayCount').textContent = fmt(todays.length);
    $('todayNet').innerHTML = fmt(todayNet) + ' <em>كجم</em>';
    $('lastWeighing').textContent = records.length ? stamp(new Date(records[0].createdAt)) : '—';
    updateConnectionCard();
    $('sidebarDeviceStatus').textContent = serialPort ? (serialPort.auto ? 'تم التعرف على الميزان تلقائيًا' : 'الميزان متصل') : 'بانتظار توصيل الميزان';
    $('recentTable').innerHTML = records.length ? records.slice(0,4).map(r=>rowMarkup(r)).join('') : '<tr class="empty-row"><td colspan="9">لا توجد عمليات مسجلة حتى الآن</td></tr>';
    renderRecords();
    renderVehicles();
    renderReports();
    $('todayDate').textContent = now().toLocaleDateString('ar-EG',{weekday:'long',year:'numeric',month:'long',day:'numeric'});
  }
  function renderRecords() {
    const filtered = searchRecords($('recordSearch')?.value || '');
    $('recordsTable').innerHTML = filtered.length ? filtered.map(r=>rowMarkup(r,true)).join('') : '<tr class="empty-row"><td colspan="8">'+(records.length ? 'لا توجد سجلات مطابقة للبحث' : 'لا توجد عمليات مسجلة')+'</td></tr>';
    $('recordCount').textContent = fmt(filtered.length) + ' من أصل ' + fmt(records.length) + ' عملية';
  }
  function renderVehicles() {
    const map = new Map();
    records.forEach(r => {
      const item = map.get(r.plate) || {plate:r.plate,driver:r.driver,customer:r.customer,count:0,net:0};
      item.driver=r.driver; item.customer=r.customer; item.count++; item.net+=r.netWeight; map.set(r.plate,item);
    });
    const vehicles = [...map.values()];
    $('vehicleCount').textContent = fmt(vehicles.length);
    $('driverCount').textContent = fmt(new Set(records.map(r=>r.driver).filter(x=>x!=='—')).size);
    $('customerCount').textContent = fmt(new Set(records.map(r=>r.customer).filter(x=>x!=='—')).size);
    $('vehiclesTable').innerHTML = vehicles.length ? vehicles.map(v=>'<tr><td>'+esc(v.plate)+'</td><td>'+esc(v.driver)+'</td><td>'+esc(v.customer)+'</td><td>'+fmt(v.count)+'</td><td>'+fmt(v.net)+' كجم</td></tr>').join('') : '<tr class="empty-row"><td colspan="5">لا توجد بيانات بعد</td></tr>';
  }
  function renderReports() {
    const ownerFilter = activeUser?.role === 'supervisor' ? ($('supervisorReportFilter')?.value || 'all') : 'all';
    const reportSource = ownerFilter === 'all'
      ? records
      : records.filter(record => record.createdByUserId === ownerFilter);
    const filtered = reportSource.slice();
    const total = filtered.reduce((s,r)=>s+r.netWeight,0);
    $('reportCount').textContent = fmt(filtered.length);
    $('reportNet').textContent = fmt(total)+' كجم';
    $('reportAverage').textContent = fmt(filtered.length ? Math.round(total/filtered.length) : 0)+' كجم';
    $('reportRecordsTable').innerHTML = filtered.length ? filtered.map(r=>reportRowMarkup(r)).join('') : '<tr class="empty-row"><td colspan="9">'+(reportSource.length ? 'لا توجد نتائج مطابقة للبحث' : 'لا توجد عمليات مسجلة')+'</td></tr>';
    renderCustomerDirectory();
  }
  function reportRowMarkup(r) {
    const operationDate = r.createdAt ? stamp(new Date(r.createdAt)) : '—';
    const operatorName = r.createdByUserName || r.createdByUsername || '—';
    return '<tr>' +
      '<td class="record-user-cell">' + esc(operatorName) + '</td>' +
      '<td>' + esc(r.plate || '—') + '</td>' +
      '<td>' + esc(r.trailer || '—') + '</td>' +
      '<td>' + fmt(r.firstWeight) + '</td>' +
      '<td>' + fmt(r.secondWeight) + '</td>' +
      '<td><strong class="net-cell">' + fmt(r.netWeight) + ' كجم</strong></td>' +
      '<td class="report-date-cell">' + esc(operationDate) + '</td>' +
      '<td>' + esc(r.movementType || '—') + '</td>' +
      '<td><div class="report-database-actions">' +
        '<button class="table-action" data-export-ticket="' + esc(r.id) + '">تصدير Excel</button>' +
        '<button class="table-action" data-print-excel-ticket="' + esc(r.id) + '">طباعة Excel</button>' +
        '<button class="table-action" data-print-record="' + esc(r.id) + '">طباعة بون</button>' +
        '<button class="table-action" data-edit-record="' + esc(r.id) + '">تعديل</button>' +
      '</div></td>' +
      '</tr>';
  }

  function renderCustomerDirectory() {
    const query = ($('customersDirectorySearch')?.value || '').trim().toLocaleLowerCase('ar');
    const entityFilter = $('directoryTypeFilter')?.value || 'all';
    const movementFilter = $('directoryMovementFilter')?.value || 'all';
    const groups = new Map();

    records.forEach(record => {
      const name = String(record.customer || '').trim();
      if (!name || name === '—') return;

      const customerType = record.customerType === 'company' ? 'company' : 'customer';
      if (entityFilter !== 'all' && customerType !== entityFilter) return;
      if (movementFilter !== 'all' && String(record.movementType || '') !== movementFilter) return;
      if (query && !name.toLocaleLowerCase('ar').includes(query)) return;

      const key = customerType + '|' + name.toLocaleLowerCase('ar');
      const group = groups.get(key) || { name, type: customerType, count: 0, latest: record };
      group.count += 1;
      if (new Date(record.createdAt || 0).getTime() >= new Date(group.latest.createdAt || 0).getTime()) {
        group.latest = record;
      }
      groups.set(key, group);
    });

    const results = [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    const count = $('customersDirectoryCount');
    const table = $('customersDirectoryTable');
    if (count) count.textContent = fmt(results.length) + ' جهة';

    if (!table) return;
    if (!results.length) {
      const hasDirectoryData = records.some(record => record.customer && record.customer !== '—');
      table.innerHTML = '<tr class="empty-row"><td colspan="9">' +
        (hasDirectoryData ? 'لا توجد نتائج مطابقة للبحث أو الفلاتر' : 'لا توجد بيانات عملاء أو شركات مسجلة بعد') +
        '</td></tr>';
      return;
    }

    table.innerHTML = results.map(group => {
      const latest = group.latest;
      const typeLabel = group.type === 'company' ? 'شركة' : 'عميل';
      return '<tr>' +
        '<td><strong>' + esc(group.name) + '</strong></td>' +
        '<td><span class="directory-entity-type ' + group.type + '">' + typeLabel + '</span></td>' +
        '<td>' + fmt(group.count) + '</td>' +
        '<td>' + esc(latest.movementType || '—') + '</td>' +
        '<td>' + esc(latest.plate || '—') + '</td>' +
        '<td>' + esc(latest.driver || '—') + '</td>' +
        '<td>' + esc(latest.shipment || '—') + '</td>' +
        '<td>' + fmt(latest.netWeight) + ' كجم</td>' +
        '<td>' + stamp(new Date(latest.createdAt)) + '</td>' +
        '</tr>';
    }).join('');
  }

  function switchView(name) {
    // Operator accounts are intentionally limited to the single operating screen.
    if (activeUser?.role === 'operator' && name !== 'dashboard') name = 'dashboard';
    if (name === 'layout-settings' && activeUser?.role !== 'supervisor') name = activeUser?.role === 'operator' ? 'dashboard' : 'reports';
    document.querySelectorAll('.view').forEach(v=>v.classList.toggle('active',v.id==='view-'+name));
    document.querySelectorAll('.nav-link').forEach(v=>v.classList.toggle('active',v.dataset.view===name));
    const titles={dashboard:'لوحة التشغيل',weighings:'سجل عمليات الوزن',vehicles:'السيارات والعملاء',reports:'التقارير والإحصائيات','user-management':'إدارة المستخدمين',customers:'العملاء والشركات',devices:'الأجهزة والاتصال','layout-settings':'تعديل الوزن والبون'};
    $('pageTitle').textContent=titles[name]||'لوحة التشغيل';
    $('sidebar').classList.remove('open');
    if(name==='weighings')renderRecords();
    if(name==='devices')refreshDeviceExplorerPorts(false);
    if(name==='layout-settings')renderLayoutEditors();
  }
  function parseSerialWeight(line) {
    const text = String(line || '').replace(/\u0000/g, '').trim();
    if (!text) return null;
    const match = text.match(/[-+]?\d+(?:[.,]\d+)?/);
    if (!match) return null;
    const raw = match[0];
    let normalized = raw;
    if (raw.includes(',') && !raw.includes('.')) {
      const digits = raw.split(',')[1] || '';
      normalized = digits.length === 3 ? raw.replace(/,/g, '') : raw.replace(',', '.');
    } else if (raw.includes(',') && raw.includes('.')) {
      normalized = raw.replace(/,/g, '');
    }
    let value = Number(normalized);
    if (!Number.isFinite(value) || value < 0) return null;
    const detectedUnit = (text.match(/\b(kg|kgs|g|gram|lb|lbs|ton)\b/i) || [])[0]?.toLowerCase();
    const selectedUnit = $('serialUnit')?.value || 'auto';
    const unit = selectedUnit === 'auto' ? detectedUnit : selectedUnit;
    if (unit === 'g' || unit === 'gram') value /= 1000;
    else if (unit === 'lb' || unit === 'lbs') value *= 0.45359237;
    else if (unit === 'ton') value *= 1000;
    return value;
  }

  // Compatibility layer for the original CommPortHandler.ocx settings.
  // The old application exposed Settings, WaitBuffer, WeightUnit, DigiLen,
  // BeforWeight, AfterWeight, TimeOut, Getdata and GetWeight.
  function parseCommPortScaleString(value) {
    const raw = String(value || '').trim();
    const match = raw.match(/(\d{2,6})\s*,\s*([NEOSM])\s*,\s*([5-8])\s*,\s*([12])/i);
    if (!match) return null;
    const parityMap = { n: 'none', e: 'even', o: 'odd', m: 'mark', s: 'space' };
    const unitMatch = raw.match(/\b(kg|kgs|g|gram|lb|lbs|ton)\b/i);
    return {
      baudRate: Number(match[1]),
      parity: parityMap[match[2].toLowerCase()] || 'none',
      dataBits: Number(match[3]),
      stopBits: Number(match[4]),
      unit: unitMatch ? unitMatch[1].toLowerCase() : null
    };
  }

  function applyCommPortScaleString() {
    const parsed = parseCommPortScaleString($('serialScaleString')?.value);
    if (!parsed) {
      if ($('serialState')) $('serialState').textContent = 'صيغة Scale_String غير صحيحة. استخدم مثلًا 9600,n,8,1 kg';
      return false;
    }
    $('serialBaud').value = String(parsed.baudRate);
    $('serialDataBits').value = String(parsed.dataBits);
    $('serialParity').value = parsed.parity;
    $('serialStopBits').value = String(parsed.stopBits);
    if (parsed.unit) $('serialUnit').value = parsed.unit;
    $('protocolProfile').value = 'legacy-commport';
    $('serialMode').value = 'comm-port-handler';
    return true;
  }

  function getCommPortHandlerOptions() {
    return {
      waitBuffer: Math.max(0, Number.parseInt($('serialWaitBuffer')?.value || '0', 10) || 0),
      beforeWeight: String($('serialBeforeWeight')?.value || ''),
      afterWeight: String($('serialAfterWeight')?.value || ''),
      timeoutMs: Math.max(60, Math.min(5000, Number.parseInt($('serialFrameTimeout')?.value || '180', 10) || 180)),
      requestIntervalMs: Math.max(100, Math.min(10000, Number.parseInt($('serialRequestInterval')?.value || '500', 10) || 500))
    };
  }

  function parseCommPortHandlerFrame(frame) {
    let payload = String(frame || '')
      .replace(/\u0000/g, '')
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, ' ')
      .trim();
    if (!payload) return null;
    const options = getCommPortHandlerOptions();
    const digiLen = Math.max(0, Number.parseInt($('serialDigits')?.value || '0', 10) || 0);
    const numericToken = payload.match(/[-+]?\\d+(?:[.,]\\d+)?/);
    if (digiLen > 0 && numericToken && numericToken[0].replace(/\\D/g, '').length < digiLen) return null;
    if (options.beforeWeight) {
      const index = payload.indexOf(options.beforeWeight);
      if (index < 0) return null;
      payload = payload.slice(index + options.beforeWeight.length);
    }
    if (options.afterWeight) {
      const index = payload.indexOf(options.afterWeight);
      if (index < 0) return null;
      payload = payload.slice(0, index);
    }
    return parseSerialWeight(payload);
  }

  function processCommPortHandlerFrame(frame, isAutoScan = false) {
    const value = parseCommPortHandlerFrame(frame);
    if (value === null || !Number.isFinite(value) || value < 0 || value > CAPACITY) return false;
    if (isAutoScan) addAutoScanReading(value, 'legacy-commport', 'comm-port-handler');
    else applySerialValue(value);
    return true;
  }

  function flushAutoScanPendingFrame() {
    if (autoScanFlushTimer) clearTimeout(autoScanFlushTimer);
    autoScanFlushTimer = null;
    const frame = autoScanBuffer;
    autoScanBuffer = '';
    if (frame) processCommPortHandlerFrame(frame, true);
  }

  function consumeCommPortHandlerData(data, isAutoScan = false) {
    const incoming = String(data || '');
    const waitBuffer = getCommPortHandlerOptions().waitBuffer;
    if (isAutoScan) {
      autoScanBuffer += incoming;
      if (waitBuffer > 0) {
        while (autoScanBuffer.length >= waitBuffer) {
          const frame = autoScanBuffer.slice(0, waitBuffer);
          autoScanBuffer = autoScanBuffer.slice(waitBuffer);
          processCommPortHandlerFrame(frame, true);
        }
      } else {
        const lines = autoScanBuffer.split(/[\r\n]+/);
        autoScanBuffer = lines.pop() || '';
        lines.filter(Boolean).forEach(line => processCommPortHandlerFrame(line, true));
        if (autoScanBuffer) {
          if (autoScanFlushTimer) clearTimeout(autoScanFlushTimer);
          autoScanFlushTimer = setTimeout(flushAutoScanPendingFrame, getCommPortHandlerOptions().timeoutMs);
        }
      }
      return;
    }

    legacySerialBuffer += incoming;
    if (waitBuffer > 0) {
      while (legacySerialBuffer.length >= waitBuffer) {
        const frame = legacySerialBuffer.slice(0, waitBuffer);
        legacySerialBuffer = legacySerialBuffer.slice(waitBuffer);
        processCommPortHandlerFrame(frame, false);
      }
      return;
    }

    const lines = legacySerialBuffer.split(/[\r\n]+/);
    legacySerialBuffer = lines.pop() || '';
    lines.filter(Boolean).forEach(line => processCommPortHandlerFrame(line, false));
    const afterMarker = getCommPortHandlerOptions().afterWeight;
    if (afterMarker && legacySerialBuffer.includes(afterMarker)) {
      processCommPortHandlerFrame(legacySerialBuffer, false);
      legacySerialBuffer = '';
    } else if (legacySerialBuffer) {
      if (legacySerialFlushTimer) clearTimeout(legacySerialFlushTimer);
      legacySerialFlushTimer = setTimeout(() => {
        const frame = legacySerialBuffer;
        legacySerialBuffer = '';
        legacySerialFlushTimer = null;
        if (frame) processCommPortHandlerFrame(frame, false);
      }, getCommPortHandlerOptions().timeoutMs);
    }
  }

  function decodeCommPortCommand(value) {
    const raw = String(value || '');
    if (!raw.trim()) return [];
    if (/^HEX:/i.test(raw.trim())) {
      const hex = raw.trim().replace(/^HEX:/i, '').replace(/[^0-9a-f]/gi, '');
      if (!hex || hex.length % 2) throw new Error('أمر HEX يجب أن يحتوي على أزواج بايتات كاملة.');
      return hex.match(/.{2}/g).map(pair => parseInt(pair, 16));
    }
    const unescaped = raw
      .replace(/\\r/g, '\r')
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t')
      .replace(/\\0/g, '\0');
    return Array.from(new TextEncoder().encode(unescaped));
  }

  async function sendCommPortRequest() {
    if (!desktop || !serialPort?.desktop || serialRequestBusy || !window.desktopBridge?.writeSerialData) return;
    serialRequestBusy = true;
    try {
      const command = decodeCommPortCommand($('serialCommand')?.value);
      if (!command.length) return;
      await window.desktopBridge.writeSerialData(command);
    } catch (error) {
      $('serialState').textContent = 'تعذر إرسال أمر طلب الوزن: ' + (error?.message || String(error));
    } finally {
      serialRequestBusy = false;
    }
  }

  function stopCommPortRequestPolling() {
    if (serialRequestTimer) clearInterval(serialRequestTimer);
    serialRequestTimer = null;
    serialRequestBusy = false;
  }

  function startCommPortRequestPolling() {
    stopCommPortRequestPolling();
    if (!desktop || !String($('serialCommand')?.value || '').trim()) return;
    const interval = getCommPortHandlerOptions().requestIntervalMs;
    sendCommPortRequest();
    serialRequestTimer = setInterval(sendCommPortRequest, interval);
  }

  function loadCommPortHandlerSettings() {
    const saved = settings.serialConnection || {};
    const fields = {
      serialScaleString: 'scaleString',
      serialWaitBuffer: 'waitBuffer',
      serialBeforeWeight: 'beforeWeight',
      serialAfterWeight: 'afterWeight',
      serialDigits: 'digits',
      serialFrameTimeout: 'timeoutMs',
      serialRequestInterval: 'requestIntervalMs',
      serialCommand: 'command'
    };
    Object.entries(fields).forEach(([id, key]) => {
      const input = $(id);
      if (input && saved[key] !== undefined && saved[key] !== null) input.value = String(saved[key]);
    });
  }

  function saveCommPortHandlerSettings() {
    settings.serialConnection = {
      scaleString: $('serialScaleString')?.value || '9600,n,8,1 kg',
      waitBuffer: $('serialWaitBuffer')?.value || '0',
      beforeWeight: $('serialBeforeWeight')?.value || '',
      afterWeight: $('serialAfterWeight')?.value || '',
      digits: $('serialDigits')?.value || '0',
      timeoutMs: $('serialFrameTimeout')?.value || '180',
      requestIntervalMs: $('serialRequestInterval')?.value || '500',
      command: $('serialCommand')?.value || ''
    };
    writeJSON(SETTINGS_KEY, settings);
  }

  function parseYaohuaA9Frame(frame) {
    const bytes = Array.from(String(frame || ''), ch => ch.charCodeAt(0) & 0xff);
    // XK3190-A9+ continuous mode: STX, sign, six ASCII digits, decimal position,
    // two ASCII XOR hex digits, ETX. Never treat checksum bytes as weight.
    if (bytes.length !== 12 || bytes[0] !== 0x02 || bytes[11] !== 0x03) return null;
    const sign = String.fromCharCode(bytes[1]);
    if (sign !== '+' && sign !== '-') return null;
    const digits = bytes.slice(2, 8).map(code => String.fromCharCode(code)).join('');
    if (!/^\d{6}$/.test(digits)) return null;
    const decimalChar = String.fromCharCode(bytes[8]);
    if (!/^[0-4]$/.test(decimalChar)) return null;
    let checksum = 0;
    for (let i = 1; i <= 8; i++) checksum ^= bytes[i];
    const hexDigit = value => String.fromCharCode(value < 10 ? 48 + value : 55 + value);
    if (String.fromCharCode(bytes[9]) !== hexDigit((checksum >> 4) & 0x0f) ||
        String.fromCharCode(bytes[10]) !== hexDigit(checksum & 0x0f)) return null;
    let value = Number(digits) / (10 ** Number(decimalChar));
    if (sign === '-') value = -value;
    return Number.isFinite(value) ? value : null;
  }
  function extractYaohuaA9Frames(buffer) {
    const frames = [];
    const stx = String.fromCharCode(0x02);
    const etx = String.fromCharCode(0x03);
    let rest = String(buffer || '');
    while (rest.length) {
      const start = rest.indexOf(stx);
      if (start < 0) return { frames, rest: rest.slice(-1) };
      if (start > 0) rest = rest.slice(start);
      const end = rest.indexOf(etx, 1);
      if (end < 0) return { frames, rest: rest.slice(0, 64) };
      frames.push(rest.slice(0, end + 1));
      rest = rest.slice(end + 1);
    }
    return { frames, rest: '' };
  }
  function addAutoScanReading(value, profile, mode) {
    if (!Number.isFinite(value) || value < 0 || value > CAPACITY) return;
    const previous = autoScanReadings[autoScanReadings.length - 1];
    if (previous && (previous.profile !== profile || previous.mode !== mode)) autoScanReadings = [];
    autoScanReadings.push({ value: Math.round(value * 100) / 100, profile, mode, time: Date.now() });
    if (autoScanReadings.length > 5) autoScanReadings.shift();
    if (autoScanReadings.length < 3) return;
    const sample = autoScanReadings.slice(-3);
    const values = sample.map(item => item.value);
    const spread = Math.max(...values) - Math.min(...values);
    const tolerance = Math.max(0.5, Math.max(...values) * 0.0001);
    if (spread <= tolerance) {
      autoScanDetected = { ...sample[sample.length - 1], readings: values };
    }
  }

  function inspectAutoScanLine(line) {
    const clean = String(line || '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, ' ').trim();
    if (!clean) return;
    processCommPortHandlerFrame(clean, true);
  }

  function consumeAutoScanData(data) {
    const incoming = String(data || '');
    const stx = String.fromCharCode(0x02);
    const etx = String.fromCharCode(0x03);
    if (!autoScanBuffer.includes(stx) && !incoming.includes(stx) && !incoming.includes(etx)) {
      consumeCommPortHandlerData(incoming, true);
      return;
    }
    autoScanBuffer += incoming;

    while (true) {
      const start = autoScanBuffer.indexOf(stx);
      if (start < 0) break;
      if (start > 0) {
        const prefix = autoScanBuffer.slice(0, start);
        prefix.split(/[\r\n]+/).forEach(inspectAutoScanLine);
        autoScanBuffer = autoScanBuffer.slice(start);
      }
      const end = autoScanBuffer.indexOf(etx, 1);
      if (end < 0) break;
      const frame = autoScanBuffer.slice(0, end + 1);
      const yaohuaValue = parseYaohuaA9Frame(frame);
      if (yaohuaValue !== null) {
        addAutoScanReading(yaohuaValue, 'yaohua-a9', 'yaohua-a9');
      } else {
        const inner = frame.slice(1, -1).replace(/[\x00-\x1F]/g, ' ').trim();
        const value = parseSerialWeight(inner);
        if (value !== null) addAutoScanReading(value, 'stx-etx', 'stx');
      }
      autoScanBuffer = autoScanBuffer.slice(end + 1);
    }

    const chunks = autoScanBuffer.split(/[\r\n]+/);
    autoScanBuffer = chunks.pop() || '';
    chunks.forEach(inspectAutoScanLine);

    if (autoScanBuffer.length > 512) autoScanBuffer = autoScanBuffer.slice(-128);
  }

  function applyDetectedSerialConfig(port, config, detected) {
    $('serialDevice').value = port.path;
    $('serialBaud').value = String(config.baudRate);
    $('serialDataBits').value = String(config.dataBits);
    $('serialStopBits').value = String(config.stopBits);
    $('serialParity').value = config.parity;
    $('serialFlow').value = 'none';
    $('protocolProfile').value = detected.profile;
    $('serialMode').value = detected.mode;
    const configuredUnit = parseCommPortScaleString($('serialScaleString')?.value)?.unit;
    $('serialUnit').value = configuredUnit || 'auto';
    $('weightMode').value = 'auto';
    activeWeightSource = 'serial';
    rawScaleWeight = detected.value;
    setWeight(detected.value);
    setStability(true);
    serialPort = { desktop: true, path: port.path, auto: true };
    serialReading = true;
    legacySerialBuffer = '';
    startCommPortRequestPolling();
    $('serialConnect').disabled = true;
    $('serialDisconnect').disabled = false;
    $('sidebarDeviceStatus').textContent = 'تم التعرف على الميزان تلقائيًا';
    $('serialState').textContent = 'تم التعرف على الميزان تلقائيًا: ' + port.path + ' · ' + config.baudRate + ' baud · ' + config.dataBits + '-' + config.parity + '-' + config.stopBits;
    renderAll();
    showToast('تم التعرف على الميزان وتوصيله تلقائيًا');
  }

  async function autoDetectSerialPorts(ports) {
    if (autoScanRunning || !autoDetectionEnabled || $('weightMode').value === 'manual' || serialPort) return;
    autoScanRunning = true;
    const preferredScaleSettings = parseCommPortScaleString($('serialScaleString')?.value);
    const commonBauds = [9600, 4800, 19200, 2400, 1200, 38400, 57600, 115200, 600, 300, 230400];
    const configs = commonBauds.map(baudRate => ({ baudRate, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none' }));
    if (preferredScaleSettings) configs.unshift({ ...preferredScaleSettings, flowControl: 'none' });
    for (const baudRate of [9600, 4800, 2400, 19200]) {
      configs.push(
        { baudRate, dataBits: 7, stopBits: 1, parity: 'even', flowControl: 'none' },
        { baudRate, dataBits: 7, stopBits: 1, parity: 'odd', flowControl: 'none' },
        { baudRate, dataBits: 8, stopBits: 1, parity: 'even', flowControl: 'none' }
      );
    }
    const usbSerialVendors = new Set(['1a86', '0403', '067b', '10c4', '1a87', '1b4f', '2e8a', '2341']);
    const rankedPorts = ports.slice().sort((a, b) => {
      const rank = item => usbSerialVendors.has(String(item.vendorId || '').toLowerCase()) ? 0 : item.vendorId ? 1 : 2;
      return rank(a) - rank(b);
    });
    $('serialUnit').value = preferredScaleSettings?.unit || 'auto';
    $('serialState').textContent = 'تم العثور على ' + rankedPorts.length + ' منفذ. البرنامج يفحص الكابل والبروتوكول وإعدادات الاتصال تلقائيًا...';
    let lastError = '';
    try {
      for (const port of rankedPorts) {
        for (let index = 0; index < configs.length; index++) {
          if (!autoDetectionEnabled || $('weightMode').value === 'manual') return;
          const config = configs[index];
          autoScanAttemptActive = true;
          deviceExplorerCurrentConfig = { path: port.path, ...config };
          if (autoScanFlushTimer) clearTimeout(autoScanFlushTimer);
          autoScanFlushTimer = null;
          autoScanBuffer = '';
          autoScanReadings = [];
          autoScanDetected = null;
          $('serialState').textContent = 'فحص ' + port.path + ' · ' + config.baudRate + ' baud · إعداد ' + (index + 1) + ' من ' + configs.length;
          try {
            await window.desktopBridge.closeSerialPort();
            await window.desktopBridge.openSerialPort({ path: port.path, ...config });
            serialPort = { desktop: true, path: port.path, autoPending: true };
            startCommPortRequestPolling();
            const waitMs = index < 5 ? 2400 : 1600;
            const deadline = Date.now() + waitMs;
            while (Date.now() < deadline && !autoScanDetected && autoDetectionEnabled) {
              await new Promise(resolve => setTimeout(resolve, 75));
            }
            if (autoScanDetected) {
              const detected = autoScanDetected;
              autoScanAttemptActive = false;
              applyDetectedSerialConfig(port, config, detected);
              autoScanRunning = false;
              autoRetryAt = Date.now() + 60000;
              return;
            }
          } catch (error) {
            lastError = error?.message || String(error);
          }
          stopCommPortRequestPolling();
          try { await window.desktopBridge.closeSerialPort(); } catch (error) { lastError = error?.message || String(error); }
          serialPort = null;
        }
      }
      if (autoDetectionEnabled && $('weightMode').value !== 'manual') {
        $('serialState').textContent = lastError
          ? 'ظهرت منافذ COM لكن لم يتم تأكيد قراءة وزن صحيحة. آخر خطأ: ' + lastError
          : 'تم فحص المنافذ والإعدادات الشائعة، ولم تصل قراءة وزن مؤكدة. اترك الميزان في وضع الإرسال المستمر أو راجع تعريف USB.';
      }
      serialPort = null;
      serialReading = false;
      activeWeightSource = 'waiting';
      autoRetryAt = Date.now() + 20000;
    } finally {
      autoScanAttemptActive = false;
      autoScanRunning = false;
    }
  }

  function applySerialValue(value) {
    if (value === null || !Number.isFinite(value)) return false;
    if (value < 0) {
      $('serialState').textContent = 'قراءة سالبة من المؤشر؛ لم يتم اعتمادها كوزن حمولة.';
      return false;
    }
    if ($('weightMode').value === 'manual') return false;
    activeWeightSource = 'serial';
    rawScaleWeight = Math.min(CAPACITY, value);
    setWeight(rawScaleWeight);
    setStability(true);
    $('serialState').textContent = 'متصل — آخر قراءة: ' + fmt(value) + ' كجم · ' + ($('protocolProfile').selectedOptions[0]?.text || 'Generic');
    return true;
  }
  function consumeDesktopSerialData(data) {
    if ($('serialMode').value === 'comm-port-handler') {
      consumeCommPortHandlerData(data, false);
      return;
    }
    if ($('serialMode').value === 'continuous' && !/[\r\n\x02\x03]/.test(String(data || ''))) {
      const directValue = parseSerialWeight(data);
      if (directValue !== null) applySerialValue(directValue);
      return;
    }
    if ($('protocolProfile').value === 'yaohua-a9') {
      desktopSerialBuffer += data;
      const extracted = extractYaohuaA9Frames(desktopSerialBuffer);
      desktopSerialBuffer = extracted.rest;
      for (const frame of extracted.frames) {
        const value = parseYaohuaA9Frame(frame);
        if (value !== null) applySerialValue(value);
      }
      return;
    }
    desktopSerialBuffer += data;
    const split = splitSerialFrames(desktopSerialBuffer, $('serialMode').value);
    desktopSerialBuffer = split.rest;
    for (const frame of split.frames) applySerialValue(parseSerialWeight(frame));
    if (desktopSerialBuffer.length > 2048) desktopSerialBuffer = desktopSerialBuffer.slice(-256);
  }
  async function connectSerial() {
    if (desktop) {
      try {
        if (autoScanRunning) { showToast('انتظر انتهاء البحث التلقائي أولًا.'); return; }
        autoDetectionEnabled = false;
        const selectedPath = $('serialDevice').value;
        if (!selectedPath) { showToast('اختر منفذ COM أولاً'); return; }
        if ($('protocolProfile').value === 'legacy-commport' || $('serialMode').value === 'comm-port-handler') {
          if (!applyCommPortScaleString()) return;
        }
        deviceExplorerCurrentConfig = {
          path: selectedPath,
          baudRate: Number($('serialBaud').value),
          dataBits: Number($('serialDataBits').value),
          stopBits: Number($('serialStopBits').value),
          parity: $('serialParity').value,
          flowControl: $('serialFlow').value
        };
        await window.desktopBridge.openSerialPort(deviceExplorerCurrentConfig);
        serialPort = { desktop: true, path: selectedPath };
        serialReading = true;
        desktopSerialBuffer = '';
        legacySerialBuffer = '';
        startCommPortRequestPolling();
        $('serialState').textContent = 'متصل بالمنفذ ' + selectedPath + ' — في انتظار بيانات الميزان';
        $('serialConnect').disabled = true;
        $('serialDisconnect').disabled = false;
        renderAll();
        showToast('تم فتح منفذ الميزان');
      } catch (error) {
        serialPort = null;
        renderAll();
        $('serialState').textContent = 'تعذر الاتصال: ' + error.message;
        showToast('لم يتم الاتصال بالميزان');
      }
      return;
    }
    if (!('serial' in navigator)) {
      showToast('الاتصال التسلسلي يحتاج Chrome أو Edge على كمبيوتر عبر HTTPS.');
      $('serialState').textContent = 'المتصفح لا يدعم Web Serial';
      return;
    }
    try {
      deviceExplorerCurrentConfig = { path: 'Web Serial', baudRate: Number($('serialBaud').value), dataBits: Number($('serialDataBits').value), stopBits: Number($('serialStopBits').value), parity: $('serialParity').value, flowControl: $('serialFlow').value };
      serialPort = await navigator.serial.requestPort();
      await serialPort.open({ baudRate: deviceExplorerCurrentConfig.baudRate, dataBits: deviceExplorerCurrentConfig.dataBits, stopBits: deviceExplorerCurrentConfig.stopBits, parity: deviceExplorerCurrentConfig.parity, flowControl: deviceExplorerCurrentConfig.flowControl });
      serialReading = true;
      $('serialState').textContent = 'متصل — في انتظار بيانات الميزان';
      $('serialConnect').disabled = true;
      $('serialDisconnect').disabled = false;
      renderAll();
      showToast('تم الاتصال بالمنفذ. في انتظار بيانات الميزان.');
      readSerial();
    } catch (error) {
      serialPort = null;
      renderAll();
      $('serialState').textContent = 'تعذر الاتصال: ' + (error.message || 'لم يتم اختيار منفذ');
      showToast('لم يتم الاتصال بالميزان');
    }
  }
  function splitSerialFrames(buffer, mode) {
    if (mode === 'stx') {
      const frames = [];
      let rest = buffer;
      const stx = String.fromCharCode(2);
      const etx = String.fromCharCode(3);
      while (true) {
        const begin = rest.indexOf(stx);
        if (begin < 0) return { frames, rest: rest.slice(-2048) };
        const finish = rest.indexOf(etx, begin + 1);
        if (finish < 0) return { frames, rest: rest.slice(begin) };
        frames.push(rest.slice(begin + 1, finish));
        rest = rest.slice(finish + 1);
      }
    }
    if (mode === 'continuous') {
      const chunks = buffer.split(/[\r\n]+/).filter(Boolean);
      if (chunks.length > 1) return { frames: chunks.slice(0, -1), rest: chunks[chunks.length - 1].slice(-256) };
      if (buffer.length >= 24) return { frames: [buffer], rest: buffer.slice(-12) };
      return { frames: [], rest: buffer };
    }
    const lines = buffer.split(/[\r\n]+/);
    return { frames: lines.slice(0, -1).filter(Boolean), rest: lines[lines.length - 1] || '' };
  }
  async function readSerial() {
    let buffer = '';
    while (serialPort && serialPort.readable && serialReading) {
      try {
        serialReader = serialPort.readable.getReader();
        while (serialReading) {
          const result = await serialReader.read();
          if (result.done) break;
          const incoming = new TextDecoder().decode(result.value);
          const bytes = Array.from(result.value);
          let base64 = '';
          try { base64 = btoa(bytes.map(byte => String.fromCharCode(byte)).join('')); } catch {}
          recordDeviceExplorerData({ text: incoming, byteLength: bytes.length, hex: bytes.map(byte => byte.toString(16).padStart(2, '0')).join(''), base64 });
          buffer += incoming;
          if ($('serialMode').value === 'comm-port-handler') {
            consumeCommPortHandlerData(incoming, false);
          } else if ($('protocolProfile').value === 'yaohua-a9') {
            const extracted = extractYaohuaA9Frames(buffer);
            buffer = extracted.rest;
            for (const frame of extracted.frames) applySerialValue(parseYaohuaA9Frame(frame));
          } else {
            const split = splitSerialFrames(buffer, $('serialMode').value);
            buffer = split.rest;
            for (const frame of split.frames) applySerialValue(parseSerialWeight(frame));
          }
          if (buffer.length > 2048) buffer = buffer.slice(-256);
        }
      } catch (error) {
        if (serialReading) $('serialState').textContent = 'انقطع تدفق البيانات: ' + error.message;
      } finally {
        try { serialReader.releaseLock(); } catch {}
        serialReader = null;
      }
    }
  }
  async function disconnectSerial() {
    autoDetectionEnabled = false;
    serialReading = false;
    stopCommPortRequestPolling();
    if (legacySerialFlushTimer) clearTimeout(legacySerialFlushTimer);
    if (autoScanFlushTimer) clearTimeout(autoScanFlushTimer);
    legacySerialFlushTimer = null;
    autoScanFlushTimer = null;
    legacySerialBuffer = '';
    autoScanBuffer = '';
    if (desktop && serialPort?.desktop) {
      try { await window.desktopBridge.closeSerialPort(); } catch {}
      serialPort = null;
      $('serialConnect').disabled = false;
      $('serialDisconnect').disabled = true;
      $('serialState').textContent = 'غير متصل — يمكنك إدخال الوزن يدويًا';
      $('sidebarDeviceStatus').textContent = 'بانتظار توصيل الميزان';
      renderAll();
      showToast('تم قطع الاتصال بالميزان');
      return;
    }
    try { if (serialReader) await serialReader.cancel(); } catch {}
    try { if (serialPort) await serialPort.close(); } catch {}
    serialPort = null;
    serialReader = null;
    $('serialConnect').disabled = false;
    $('serialDisconnect').disabled = true;
    $('serialState').textContent = 'غير متصل — يمكنك إدخال الوزن يدويًا';
    $('sidebarDeviceStatus').textContent = 'بانتظار توصيل الميزان';
    renderAll();
    showToast('تم قطع الاتصال بالميزان');
  }
  function excelRowForRecord(r) {
    return {
      'السيارة': r.plate || '—',
      'المقطورة': r.trailer || '—',
      'الوزنة الأولى': r.firstWeight ?? '',
      'الوزنة الثانية': r.secondWeight ?? '',
      'الصافي': r.netWeight ?? '',
      'التاريخ': r.createdAt ? stamp(new Date(r.createdAt)) : '—',
      'صادر / وارد': r.movementType || '—'
    };
  }

  function excelColumnName(index) {
    let name = '';
    let value = index + 1;
    while (value > 0) {
      const remainder = (value - 1) % 26;
      name = String.fromCharCode(65 + remainder) + name;
      value = Math.floor((value - 1) / 26);
    }
    return name;
  }

  function escapeExcelXml(value) {
    return String(value ?? '')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function joinExcelBytes(chunks) {
    const totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const result = new Uint8Array(totalLength);
    let offset = 0;
    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.length;
    }
    return result;
  }

  function crc32Excel(bytes) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) {
      crc ^= bytes[i];
      for (let bit = 0; bit < 8; bit++) {
        crc = (crc >>> 1) ^ ((crc & 1) ? 0xEDB88320 : 0);
      }
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function zipExcelFiles(files) {
    const encoder = new TextEncoder();
    const localParts = [];
    const centralParts = [];
    let localOffset = 0;
    const dosDate = 0x0021;

    for (const file of files) {
      const name = encoder.encode(file.name);
      const data = encoder.encode(file.content);
      const checksum = crc32Excel(data);

      const localHeader = new Uint8Array(30);
      const localView = new DataView(localHeader.buffer);
      localView.setUint32(0, 0x04034B50, true);
      localView.setUint16(4, 20, true);
      localView.setUint16(6, 0x0800, true);
      localView.setUint16(8, 0, true);
      localView.setUint16(10, 0, true);
      localView.setUint16(12, dosDate, true);
      localView.setUint32(14, checksum, true);
      localView.setUint32(18, data.length, true);
      localView.setUint32(22, data.length, true);
      localView.setUint16(26, name.length, true);
      localView.setUint16(28, 0, true);
      const localPart = joinExcelBytes([localHeader, name, data]);
      localParts.push(localPart);

      const centralHeader = new Uint8Array(46);
      const centralView = new DataView(centralHeader.buffer);
      centralView.setUint32(0, 0x02014B50, true);
      centralView.setUint16(4, 20, true);
      centralView.setUint16(6, 20, true);
      centralView.setUint16(8, 0x0800, true);
      centralView.setUint16(10, 0, true);
      centralView.setUint16(12, 0, true);
      centralView.setUint16(14, dosDate, true);
      centralView.setUint32(16, checksum, true);
      centralView.setUint32(20, data.length, true);
      centralView.setUint32(24, data.length, true);
      centralView.setUint16(28, name.length, true);
      centralView.setUint16(30, 0, true);
      centralView.setUint16(32, 0, true);
      centralView.setUint16(34, 0, true);
      centralView.setUint16(36, 0, true);
      centralView.setUint32(38, 0, true);
      centralView.setUint32(42, localOffset, true);
      centralParts.push(joinExcelBytes([centralHeader, name]));

      localOffset += localPart.length;
    }

    const centralDirectory = joinExcelBytes(centralParts);
    const endRecord = new Uint8Array(22);
    const endView = new DataView(endRecord.buffer);
    endView.setUint32(0, 0x06054B50, true);
    endView.setUint16(4, 0, true);
    endView.setUint16(6, 0, true);
    endView.setUint16(8, files.length, true);
    endView.setUint16(10, files.length, true);
    endView.setUint32(12, centralDirectory.length, true);
    endView.setUint32(16, localOffset, true);
    endView.setUint16(20, 0, true);

    return joinExcelBytes([...localParts, centralDirectory, endRecord]);
  }

  function buildExcelWorkbookBlob(rows, requestedSheetName) {
    const safeRows = Array.isArray(rows) ? rows : [];
    const headers = Object.keys(safeRows[0] || {});
    const table = [headers, ...safeRows.map(row => headers.map(header => row[header]))];
    const lastColumn = excelColumnName(Math.max(0, headers.length - 1));
    const sheetRows = table.map((cells, rowIndex) => {
      const rowNumber = rowIndex + 1;
      const cellXml = cells.map((value, columnIndex) => {
        const reference = excelColumnName(columnIndex) + rowNumber;
        if (value == null || value === '') return '<c r="' + reference + '"/>';
        if (typeof value === 'number' && Number.isFinite(value)) {
          return '<c r="' + reference + '"><v>' + String(value) + '</v></c>';
        }
        return '<c r="' + reference + '" t="inlineStr"><is><t xml:space="preserve">' +
          escapeExcelXml(value) + '</t></is></c>';
      }).join('');
      return '<row r="' + rowNumber + '">' + cellXml + '</row>';
    }).join('');
    const columns = headers.map((_, index) => {
      const column = index + 1;
      return '<col min="' + column + '" max="' + column + '" width="23" customWidth="1"/>';
    }).join('');
    const sheetName = escapeExcelXml(String(requestedSheetName || 'Sheet1').slice(0, 31));

    const files = [
      {
        name: '[Content_Types].xml',
        content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
          '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
          '</Types>'
      },
      {
        name: '_rels/.rels',
        content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
          '</Relationships>'
      },
      {
        name: 'xl/workbook.xml',
        content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
          'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
          '<sheets><sheet name="' + sheetName + '" sheetId="1" r:id="rId1"/></sheets></workbook>'
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
          '</Relationships>'
      },
      {
        name: 'xl/worksheets/sheet1.xml',
        content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
          '<dimension ref="A1:' + lastColumn + table.length + '"/>' +
          '<sheetViews><sheetView workbookViewId="0"/></sheetViews>' +
          '<sheetFormatPr defaultRowHeight="18"/><cols>' + columns + '</cols>' +
          '<sheetData>' + sheetRows + '</sheetData>' +
          '<autoFilter ref="A1:' + lastColumn + table.length + '"/>' +
          '</worksheet>'
      }
    ];
    const bytes = zipExcelFiles(files);
    return new Blob([bytes], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
  }

  function downloadExcelBlob(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  async function exportTicketExcel(id) {
    const record = records.find(r => r.id === id);
    if (!record) { showToast('لم يتم العثور على المعاملة المطلوبة'); return; }
    if (desktop && window.desktopBridge?.exportExcel) {
      try {
        const result = await window.desktopBridge.exportExcel([record], {
          fileName: 'Weighbridge-Ticket-' + record.id + '.xlsx',
          openAfterExport: true
        });
        if (!result.canceled) showToast('تم تصدير وفتح ملف Excel للتذكرة ' + record.id);
      } catch (error) { showToast('تعذر تصدير ملف Excel: ' + error.message); }
      return;
    }
    if (!window.XLSX) {
      const row = excelRowForRecord(record);
      const blob = buildExcelWorkbookBlob([row], 'بيانات التذكرة');
      downloadExcelBlob(blob, 'Weighbridge-Ticket-' + record.id + '.xlsx');
      showToast('تم تنزيل ملف Excel للتذكرة ' + record.id);
      return;
    }
    const row = excelRowForRecord(record);
    const sheet = XLSX.utils.json_to_sheet([row]);
    sheet['!cols'] = Object.keys(row).map(() => ({ wch: 23 }));
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'بيانات التذكرة');
    XLSX.writeFile(book, 'Weighbridge-Ticket-' + record.id + '.xlsx');
    showToast('تم تنزيل ملف Excel للتذكرة ' + record.id);
  }

  function getReportExportRecords() {
    if (activeUser?.role !== 'supervisor') return records.slice();
    const ownerFilter = $('supervisorReportFilter')?.value || 'all';
    return ownerFilter === 'all' ? records.slice() : records.filter(record => record.createdByUserId === ownerFilter);
  }

  function printExcelReport(recordsToPrint = getReportExportRecords()) {
    const exportRecords = recordsToPrint;
    if (!exportRecords.length) { showToast('لا توجد عمليات لطباعتها'); return; }
    const rows = exportRecords.map(excelRowForRecord);
    const columns = Object.keys(rows[0] || {});
    const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[char]);
    const tableHead = columns.map(column => '<th>' + escapeHtml(column) + '</th>').join('');
    const tableRows = rows.map(row => '<tr>' + columns.map(column => '<td>' + escapeHtml(row[column]) + '</td>').join('') + '</tr>').join('');
    const existingArea = document.getElementById('weightReportPrintArea');
    const existingStyle = document.getElementById('weightReportPrintStyle');
    existingArea?.remove();
    existingStyle?.remove();

    const printArea = document.createElement('section');
    printArea.id = 'weightReportPrintArea';
    printArea.innerHTML = `
      <p class="weight-report-count">الإجمالي: ${fmt(exportRecords.length)}</p>
      <table dir="rtl"><thead><tr>${tableHead}</tr></thead><tbody>${tableRows}</tbody></table>
    `;
    const printStyle = document.createElement('style');
    printStyle.id = 'weightReportPrintStyle';
    printStyle.textContent = `
      #weightReportPrintArea { display:none; }
      @media print {
        body.printing-weight-report > *:not(#weightReportPrintArea) { display:none !important; }
        body.printing-weight-report #weightReportPrintArea {
          display:block !important; box-sizing:border-box !important; width:100% !important;
          padding:0 !important; margin:0 !important; background:#fff !important;
          color:#172744 !important; direction:rtl !important;
          font-family:Arial,Tahoma,sans-serif !important;
        }
        #weightReportPrintArea .weight-report-count {
          margin:0 0 8px !important; padding:0 !important;
          color:#172744 !important; font-size:12px !important;
          font-weight:700 !important; text-align:right !important;
        }
        #weightReportPrintArea table {
          direction:rtl !important; width:100% !important; max-width:100% !important;
          table-layout:fixed !important; border-collapse:collapse !important;
          font-size:8px !important; white-space:normal !important;
        }
        #weightReportPrintArea th,#weightReportPrintArea td {
          box-sizing:border-box !important; direction:rtl !important;
          unicode-bidi:plaintext !important; border:1px solid #aab4c2 !important;
          padding:5px 3px !important; text-align:center !important;
          line-height:1.4 !important; white-space:normal !important;
          overflow-wrap:anywhere !important;
        }
        #weightReportPrintArea th {
          background:#edf0f5 !important; color:#172744 !important;
          font-weight:bold !important;
        }
        #weightReportPrintArea th:nth-child(1),#weightReportPrintArea td:nth-child(1) { width:13% !important; }
        #weightReportPrintArea th:nth-child(2),#weightReportPrintArea td:nth-child(2) { width:13% !important; }
        #weightReportPrintArea th:nth-child(3),#weightReportPrintArea td:nth-child(3) { width:13% !important; }
        #weightReportPrintArea th:nth-child(4),#weightReportPrintArea td:nth-child(4) { width:13% !important; }
        #weightReportPrintArea th:nth-child(5),#weightReportPrintArea td:nth-child(5) { width:14% !important; }
        #weightReportPrintArea th:nth-child(6),#weightReportPrintArea td:nth-child(6) { width:19% !important; }
        #weightReportPrintArea th:nth-child(7),#weightReportPrintArea td:nth-child(7) { width:15% !important; }
      }
      @page { size:A4 portrait; margin:9mm; }
    `;
    document.head.appendChild(printStyle);
    document.body.appendChild(printArea);
    document.body.classList.add('printing-weight-report');

    const cleanup = () => {
      document.body.classList.remove('printing-weight-report');
      printArea.remove();
      printStyle.remove();
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup, { once: true });
    try {
      window.focus();
      window.print();
    } catch (error) {
      cleanup();
      showToast('تعذرت طباعة التقرير: ' + error.message);
    }
  }

  function printExcelTicket(recordId) {
    const record = records.find(item => String(item.id) === String(recordId));
    if (!record) { showToast('لم يتم العثور على العملية المطلوبة للطباعة'); return; }
    printExcelReport([record]);
  }

  async function exportExcel() {
    const exportRecords = getReportExportRecords();
    if (!exportRecords.length) { showToast('لا توجد عمليات لتصديرها'); return; }
    if (desktop && window.desktopBridge?.exportExcel) {
      try {
        const result = await window.desktopBridge.exportExcel(exportRecords);
        if (!result.canceled) showToast('تم تصدير ملف Excel إلى: ' + result.path);
      } catch (error) { showToast('تعذر تصدير Excel: ' + error.message); }
      return;
    }
    if (!window.XLSX) {
      const rows = exportRecords.slice().reverse().map(excelRowForRecord);
      const blob = buildExcelWorkbookBlob(rows, 'سجل الوزن');
      downloadExcelBlob(blob, 'Weighbridge-120T-Records-' + dateKey(now()) + '.xlsx');
      showToast('تم تنزيل ملف Excel بنجاح');
      return;
    }
    const rows = exportRecords.slice().reverse().map(excelRowForRecord);
    const sheet = XLSX.utils.json_to_sheet(rows);
    sheet['!cols'] = Object.keys(rows[0]).map(() => ({ wch: 23 }));
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'سجل الوزن');
    XLSX.writeFile(book, 'Weighbridge-120T-Records-' + dateKey(now()) + '.xlsx');
    showToast('تم تنزيل ملف Excel بنجاح');
  }

  function exportCSV() {
    const exportRecords = getReportExportRecords();
    if(!exportRecords.length){showToast('لا توجد عمليات لتصديرها');return;}
    const header=['السيارة','المقطورة','الوزنة الأولى','الوزنة الثانية','الصافي','التاريخ','صادر / وارد'];
    const lines=[header,...exportRecords.map(r=>Object.values(excelRowForRecord(r)))];
    const csv='\uFEFF'+lines.map(row=>row.map(v=>'"'+String(v).replace(/"/g,'""')+'"').join(',')).join('\r\n');
    const blob=new Blob([csv],{type:'text/csv;charset=utf-8;'});
    const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='weighbridge-records.csv';a.click();URL.revokeObjectURL(url);
    showToast('تم تجهيز ملف CSV');
  }

  // Keep operator account names out of printed tickets and remove any saved username field.
  const removedOperatorNameField = removeOperatorNameFromTicket();

  // One-time local settings migration: move custom ticket fields that an earlier
  // build placed after net weight to the correct position before net weight.
  const reorderedCustomTicketFields = moveCustomTicketFieldsBeforeNet();
  if (removedOperatorNameField || reorderedCustomTicketFields) writeJSON(SETTINGS_KEY, settings);

  renderConfiguredWeightForms();
  renderLayoutEditors();
  document.querySelectorAll('[data-layout-tab]').forEach(button => {
    button.addEventListener('click', () => showLayoutTab(button.dataset.layoutTab));
  });
  $('addWeightFieldButton').addEventListener('click', addWeightField);
  $('addTicketFieldButton').addEventListener('click', addTicketField);
  $('addTicketStaticTextButton').addEventListener('click', addTicketStaticText);
  $('restoreLayoutDefaults').addEventListener('click', () => {
    if (!confirm('استعادة خانات الوزن والبون الافتراضية؟ سيتم استبدال إعدادات العرض الحالية فقط ولن تُحذف سجلات الوزن.')) return;
    settings.weightFields = JSON.parse(JSON.stringify(DEFAULT_WEIGHT_FIELDS));
    settings.ticketFields = JSON.parse(JSON.stringify(DEFAULT_TICKET_FIELDS));
    settings.ticketHeaderColumns = JSON.parse(JSON.stringify(DEFAULT_TICKET_HEADER_COLUMNS));
    persistLayoutSettings('تمت استعادة إعدادات الوزن والبون الافتراضية');
  });
  $('weightFieldEditor').addEventListener('click', handleLayoutEditorClick);
  $('ticketFieldEditor').addEventListener('click', handleLayoutEditorClick);
  $('ticketHeaderEditor').addEventListener('click', handleLayoutEditorClick);
  document.addEventListener('click', event => {
    const fillButton = event.target.closest('[data-fill-current]');
    if (!fillButton) return;
    const target = $(fillButton.dataset.fillTarget);
    if (!target) return;
    const current = now();
    target.value = fillButton.dataset.fillCurrent === 'date'
      ? localDateInputValue(current)
      : localTimeInputValue(current);
    target.dispatchEvent(new Event('input', { bubbles: true }));
    target.dispatchEvent(new Event('change', { bubbles: true }));
  });
  document.addEventListener('change', event => {
    const weightPosition = event.target.closest('[data-weight-position]');
    if (weightPosition) {
      moveItemToPosition(getWeightFields(), weightPosition.dataset.weightPosition, weightPosition.value, 3);
      persistLayoutSettings('تم تحديث ترتيب خانات الوزن');
      return;
    }
    const ticketPosition = event.target.closest('[data-ticket-position]');
    if (ticketPosition) {
      moveItemToPosition(getTicketFields(), ticketPosition.dataset.ticketPosition, ticketPosition.value, 1);
      persistLayoutSettings('تم تحديث ترتيب خانات البون');
      showLayoutTab('ticket');
      return;
    }
    const weightLabel = event.target.closest('[data-weight-label]');
    if (weightLabel) {
      const field = getWeightFields().find(item => item.id === weightLabel.dataset.weightLabel);
      if (field) {
        field.label = weightLabel.value.trim() || field.label;
        getTicketFields().forEach(ticketField => {
          if (ticketField.kind !== 'text' && ticketField.key === field.key && !ticketField.labelCustomized) {
            ticketField.label = field.label;
          }
        });
      }
      persistLayoutSettings('تم حفظ اسم خانة الوزن وتحديث اسمها المرتبط في البون');
      return;
    }
    const weightEnabled = event.target.closest('[data-weight-enabled]');
    if (weightEnabled) {
      const field = getWeightFields().find(item => item.id === weightEnabled.dataset.weightEnabled);
      if (field) field.enabled = weightEnabled.checked;
      persistLayoutSettings('تم تحديث ظهور خانة الوزن');
      return;
    }
    const ticketHeaderLabel = event.target.closest('[data-ticket-header-label]');
    if (ticketHeaderLabel) {
      const column = ticketHeaderLabel.dataset.ticketHeaderLabel;
      const index = Number(ticketHeaderLabel.dataset.ticketHeaderIndex);
      if (['right', 'center', 'left'].includes(column) && Number.isInteger(index) && index >= 0 && index < 3) {
        getTicketHeaderColumns()[column][index] = ticketHeaderLabel.value.trim().slice(0, 100);
      }
      persistLayoutSettings('تم حفظ رأس البون');
      showLayoutTab('ticket');
      return;
    }
    const ticketLabel = event.target.closest('[data-ticket-label]');
    if (ticketLabel) {
      const field = getTicketFields().find(item => item.id === ticketLabel.dataset.ticketLabel);
      if (field) {
        field.label = ticketLabel.value.trim() || field.label;
        if (field.kind !== 'text') field.labelCustomized = true;
      }
      persistLayoutSettings('تم حفظ اسم خانة البون');
      showLayoutTab('ticket');
      return;
    }
  });
  $('newWeightFieldName').addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); addWeightField(); } });
  $('newTicketStaticText').addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); addTicketStaticText(); } });
  document.querySelectorAll('[data-view]').forEach(b=>b.addEventListener('click',()=>switchView(b.dataset.view)));
  document.querySelectorAll('[data-go]').forEach(b=>b.addEventListener('click',()=>switchView(b.dataset.go)));
  $('mobileMenu').addEventListener('click',()=>$('sidebar').classList.toggle('open'));
  ['firstWeightInput','secondWeightInput'].forEach(id => {
    $(id).addEventListener('input', () => {
      if (ticketSaved) return;
      $('formMessage').textContent = '';
      updateCaptureUI();
    });
  });
  $('weightMode').addEventListener('change',()=>{
    if ($('weightMode').value === 'manual') {
      activeWeightSource = 'manual';
      rawScaleWeight = null;
      $('formMessage').textContent = 'وضع الإدخال اليدوي مفعل. أدخل الوزنتين في الخانتين ثم اضغط حفظ.';
    } else {
      activeWeightSource = serialPort ? 'serial' : 'waiting';
      rawScaleWeight = null;
      $('formMessage').textContent = serialPort
        ? 'تم تفعيل القراءة التلقائية للميزان. أدخل الوزنتين ثم اضغط حفظ.'
        : 'وضع التلقائي مفعل؛ وصّل الميزان لعرض القراءة المباشرة. أدخل الوزنتين ثم اضغط حفظ.';
    }
    $('weightSourceLabel').textContent = activeWeightSource === 'serial'
      ? 'قراءة من الميزان'
      : activeWeightSource === 'manual' ? 'إدخال يدوي' : 'بانتظار القراءة';
  });
  $('captureWeight').addEventListener('click',capture);
  $('resetTicket').addEventListener('click',resetTicket);
  $('supervisorAddRecord').addEventListener('click', openSupervisorAddModal);
  $('supervisorFirstWeight').addEventListener('input', updateSupervisorNetPreview);
  $('supervisorSecondWeight').addEventListener('input', updateSupervisorNetPreview);
  $('supervisorAddForm').addEventListener('submit', event => {
    event.preventDefault();
    captureSupervisorRecord();
  });
  $('cancelSupervisorAdd').addEventListener('click', closeSupervisorAddModal);
  $('recordSearch').addEventListener('input',renderRecords);
  $('customersDirectorySearch').addEventListener('input', renderCustomerDirectory);
  $('directoryTypeFilter').addEventListener('change', renderCustomerDirectory);
  $('directoryMovementFilter').addEventListener('change', renderCustomerDirectory);
  $('clearRecordSearch').addEventListener('click',()=>{ $('recordSearch').value=''; renderRecords(); });
  $('exportRecords').addEventListener('click',exportCSV);
  $('exportExcel').addEventListener('click',exportExcel);
  $('printExcel').addEventListener('click', printExcelReport);
  function setExcelSyncStatus(status) {
    const target = $('excelSyncStatus');
    if (!target) return;
    if (!desktop) {
      target.textContent = 'نسخة الويب: استخدم «تصدير Excel» لتنزيل السجل. الحفظ التلقائي في ملف Excel متاح في نسخة Windows.';
      target.classList.remove('is-error');
      return;
    }
    if (!status) {
      target.textContent = 'جارٍ تجهيز ملف Excel المرتبط...';
      return;
    }
    if (activeUser?.role === 'operator') {
      target.textContent = 'يتم حفظ سجلات حسابك تلقائيًا. ملف Excel الشامل متاح للمشرف.';
      target.classList.remove('is-error');
      target.title = '';
      return;
    }
    target.textContent = status.ok
      ? 'مرتبط ويحفظ تلقائيًا · ' + status.path + ' · ' + fmt(status.count) + ' عملية'
      : 'تعذر تحديث ملف Excel: ' + (status.error || 'خطأ غير معروف');
    target.classList.toggle('is-error', !status.ok);
    target.title = status.path || '';
  }
  async function refreshExcelSyncStatus() {
    if (!desktop) {
      setExcelSyncStatus(null);
      $('chooseExcelFile').disabled = true;
      $('openExcelFile').disabled = true;
      return;
    }
    try { setExcelSyncStatus(await window.desktopBridge.getExcelStatus()); }
    catch (error) { setExcelSyncStatus({ ok: false, error: error.message }); }
  }
  $('chooseExcelFile').addEventListener('click', async () => {
    try {
      const result = await window.desktopBridge.chooseExcelFile();
      if (!result.canceled) {
        setExcelSyncStatus(result);
        showToast('تم ربط ملف Excel وسيتم تحديثه تلقائيًا');
      }
    } catch (error) { showToast('تعذر ربط ملف Excel: ' + error.message); }
  });
  $('openExcelFile').addEventListener('click', async () => {
    try {
      const result = await window.desktopBridge.openExcelFile();
      showToast('تم فتح ملف Excel: ' + result.path);
    } catch (error) { showToast('تعذر فتح ملف Excel: ' + error.message); }
  });
  if (desktop) {
    window.desktopBridge.onExcelSyncStatus(setExcelSyncStatus);
    refreshExcelSyncStatus();
  } else {
    setExcelSyncStatus(null);
    $('chooseExcelFile').disabled = true;
    $('openExcelFile').disabled = true;
  }
  $('serialConnect').addEventListener('click',connectSerial);
  $('explorerRefreshPorts').addEventListener('click', () => refreshDeviceExplorerPorts(true));
  $('explorerExportReport').addEventListener('click', exportDeviceExplorerReport);
  $('explorerCaptureStart').addEventListener('click', startDeviceExplorerCapture);
  $('explorerCaptureStop').addEventListener('click', stopDeviceExplorerCapture);
  $('explorerClearLog').addEventListener('click', () => {
    if (!deviceExplorerSamples.length) { showToast('سجل العينات فارغ بالفعل'); return; }
    deviceExplorerSamples = [];
    deviceExplorerLastProtocol = null;
    deviceExplorerRawBuffer = '';
    deviceExplorerSaveCounter = 0;
    saveDeviceExplorerState();
    renderDeviceExplorerSamples();
    showToast('تم مسح سجل عينات التشخيص');
  });
  $('explorerPortsTable').addEventListener('click', event => {
    const button = event.target.closest('[data-explorer-port]');
    if (!button) return;
    deviceExplorerSelectedPath = button.dataset.explorerPort;
    renderDeviceExplorerPorts();
  });
  $('serialDisconnect').addEventListener('click',disconnectSerial);

    $('protocolProfile').addEventListener('change', () => {
      const profile = $('protocolProfile').value;
      if (profile === 'yaohua-a9') {
        $('serialMode').value = 'yaohua-a9';
        $('serialBaud').value = '9600';
        $('serialDataBits').value = '8';
        $('serialParity').value = 'none';
        $('serialStopBits').value = '1';
        $('serialFlow').value = 'none';
        $('serialUnit').value = 'kg';
        $('serialState').textContent = 'ملف YAOHUA جاهز. تأكد أن المؤشر مضبوط على tF=0 (إرسال مستمر) ونفس سرعة Baud.';
      } else if (profile === 'legacy-commport') {
        $('serialMode').value = 'comm-port-handler';
        applyCommPortScaleString();
        $('serialState').textContent = 'وضع التوافق مع CommPortHandler: سيتم تطبيق Scale_String وWaitBuffer وعلامات الوزن.';
      } else if (profile === 'stx-etx') $('serialMode').value = 'stx';
      else if (profile === 'raw-stream') $('serialMode').value = 'continuous';
      else if (['rice-continuous','rice-demand','mettler','avery','cas','generic'].includes(profile)) $('serialMode').value = 'lines';
    });
  loadCommPortHandlerSettings();
  ['serialScaleString', 'serialWaitBuffer', 'serialBeforeWeight', 'serialAfterWeight', 'serialDigits', 'serialFrameTimeout', 'serialRequestInterval', 'serialCommand'].forEach(id => {
    $(id)?.addEventListener('change', saveCommPortHandlerSettings);
  });
  $('serialScaleString')?.addEventListener('blur', () => {
    if ($('protocolProfile').value === 'legacy-commport') applyCommPortScaleString();
  });

  if (desktop) {
    const refreshPorts = async (force = false) => {
      try {
        const ports = await window.desktopBridge.listSerialPorts();
        const select = $('serialDevice');
        const previous = select.value;
        select.innerHTML = '<option value="">يتم اختيار المنفذ تلقائيًا</option>';
        ports.forEach(port => {
          const option = document.createElement('option');
          option.value = port.path;
          const identity = [port.manufacturer, port.vendorId && ('VID ' + port.vendorId), port.productId && ('PID ' + port.productId)].filter(Boolean).join(' · ');
          option.textContent = port.path + (identity ? ' — ' + identity : '');
          select.appendChild(option);
        });
        if (ports.some(port => port.path === previous)) select.value = previous;
        const signature = ports.map(port => [port.path, port.vendorId || '', port.productId || ''].join(':')).sort().join('|');
        const changed = force || signature !== lastPortsSignature;
        lastPortsSignature = signature;

        if (serialPort?.path && !ports.some(port => port.path === serialPort.path) && !autoScanAttemptActive) {
          autoRetryAt = 0;
          serialPort = null;
          serialReading = false;
          activeWeightSource = 'waiting';
          $('serialConnect').disabled = false;
          $('serialDisconnect').disabled = true;
          $('sidebarDeviceStatus').textContent = 'تم فصل كابل الميزان';
          $('serialState').textContent = 'تم اكتشاف فصل الكابل. البرنامج سيبحث تلقائيًا عند إعادة توصيله.';
          renderAll();
        }

        if (!ports.length) {
          if (!serialPort && !autoScanRunning) $('serialState').textContent = 'بانتظار توصيل كابل الميزان USB أو محول USB-to-RS232...';
          return;
        }
        if (!serialPort && autoDetectionEnabled && $('weightMode').value !== 'manual' && !autoScanRunning &&
            (changed || Date.now() >= autoRetryAt)) {
          autoRetryAt = Date.now() + 20000;
          autoDetectSerialPorts(ports);
        }
      } catch (error) {
        $('serialState').textContent = 'تعذر فحص منافذ USB/COM: ' + error.message;
      }
    };

    $('refreshSerialPorts').addEventListener('click', () => refreshPorts(true));
    $('autoSerialSettings').addEventListener('click', async () => {
      autoDetectionEnabled = true;
      autoRetryAt = 0;
      if (serialPort?.desktop && !serialPort.autoPending) {
        try { await window.desktopBridge.closeSerialPort(); } catch {}
        serialPort = null;
        renderAll();
      }
      await refreshPorts(true);
      if (!autoScanRunning && !serialPort) {
        const ports = await window.desktopBridge.listSerialPorts();
        if (ports.length) autoDetectSerialPorts(ports);
        else $('serialState').textContent = 'لم يظهر منفذ USB/COM. افحص الكابل وتعريف المحول.';
      }
    });
    $('usbHelp').addEventListener('click', async () => {
      await refreshPorts(true);
      showToast('وصل الكابل فقط؛ البرنامج يبحث عن منفذ USB/COM تلقائيًا.');
    });

    window.desktopBridge.onSerialData(data => {
      const incoming = typeof data === 'string' ? data : String(data?.text ?? '');
      recordDeviceExplorerData(data);
      if (autoScanAttemptActive) consumeAutoScanData(incoming);
      else consumeDesktopSerialData(incoming);
    });
    window.desktopBridge.onSerialError(error => {
      if (!autoScanAttemptActive) $('serialState').textContent = 'خطأ في منفذ COM: ' + error;
    });
    window.desktopBridge.onSerialClosed(() => {
      if (autoScanAttemptActive) return;
      stopCommPortRequestPolling();
      serialPort = null;
      serialReading = false;
      if ($('weightMode').value !== 'manual') activeWeightSource = 'waiting';
      if (autoDetectionEnabled) autoRetryAt = 0;
      $('serialConnect').disabled = false;
      $('serialDisconnect').disabled = true;
      $('sidebarDeviceStatus').textContent = 'بانتظار توصيل الميزان';
      $('serialState').textContent = autoDetectionEnabled
        ? 'انقطع اتصال الميزان؛ جاري إعادة الاكتشاف تلقائيًا.'
        : 'تم إغلاق الاتصال اليدوي.';
      renderAll();
    });

    startSerialMonitoring = () => {
      autoDetectionEnabled = true;
      if (!serialMonitorTimer) {
        refreshPorts(true);
        serialMonitorTimer = setInterval(() => refreshPorts(false), 2000);
      }
    };
    stopSerialMonitoring = () => {
      autoDetectionEnabled = false;
      if (serialMonitorTimer) clearInterval(serialMonitorTimer);
      serialMonitorTimer = null;
    };
  } else {
    $('serialDevice').disabled = true;
    $('refreshSerialPorts').disabled = true;
    $('autoSerialSettings').disabled = true;
    $('serialDevice').innerHTML = '<option>اكتشاف تلقائي للأجهزة متاح في نسخة Windows</option>';
    $('serialState').textContent = 'لأسباب أمان المتصفح، اكتشاف الكابل تلقائيًا متاح في نسخة Windows فقط. استخدم اختيار المنفذ من المتصفح عند الحاجة.';
  }

  if (desktop) {
    $('storageMode').textContent = 'SQLite';
    $('storageDescription').textContent = 'قاعدة بيانات محلية على هذا الكمبيوتر — لا تحتاج إنترنت';
    $('tcpConnect').addEventListener('click', async () => {
      try {
        await window.desktopBridge.tcpConnect({ host: $('tcpHost').value, port: $('tcpPort').value });
        $('tcpState').textContent = 'متصل — يستقبل البيانات من الشبكة المحلية';
        $('tcpConnect').disabled = true; $('tcpDisconnect').disabled = false;
        showToast('تم اتصال TCP');
      } catch (error) { $('tcpState').textContent = 'فشل الاتصال: ' + error.message; }
    });
    $('tcpDisconnect').addEventListener('click', async () => {
      await window.desktopBridge.tcpDisconnect();
      $('tcpState').textContent = 'تم قطع اتصال TCP';
      $('tcpConnect').disabled = false; $('tcpDisconnect').disabled = true;
    });
    window.desktopBridge.onTcpData(data => {
      const value = parseSerialWeight(data);
      if (value !== null) {
        if ($('weightMode').value !== 'manual') {
          activeWeightSource = 'serial';
          rawScaleWeight = Math.min(CAPACITY, value);
          setWeight(rawScaleWeight); setStability(true);
        }
        $('tcpState').textContent = 'متصل — آخر قراءة: ' + fmt(value) + ' كجم';
      }
    });
    window.desktopBridge.onTcpClosed(() => {
      $('tcpState').textContent = 'انقطع اتصال TCP';
      $('tcpConnect').disabled = false; $('tcpDisconnect').disabled = true;
    });
  } else {
    $('tcpConnect').disabled = true;
    $('tcpDisconnect').disabled = true;
    $('tcpState').textContent = 'اتصال TCP الخام متاح في نسخة Windows فقط';
  }

  if (!desktop && !('serial' in navigator)) $('serialState').textContent = 'استخدم Chrome أو Edge على كمبيوتر لعرض منافذ Serial.';
  if (navigator.serial) navigator.serial.addEventListener('disconnect', () => { if (serialPort) disconnectSerial(); });
  $('printReport').addEventListener('click', () => printExcelReport());
  $('closeTicket').addEventListener('click',()=>$('ticketModal').classList.remove('open'));
  $('closeTicket2').addEventListener('click',()=>$('ticketModal').classList.remove('open'));
  $('printTicket').addEventListener('click',printTicketOnly);
  $('ticketModal').addEventListener('click',e=>{if(e.target===$('ticketModal'))$('ticketModal').classList.remove('open');});
  document.addEventListener('click',e=>{
    const editButton = e.target.closest('[data-edit-record]');
    if (editButton) { openSupervisorEditModal(editButton.dataset.editRecord); return; }
    const printExcelButton = e.target.closest('[data-print-excel-ticket]');
    if (printExcelButton) { printExcelTicket(printExcelButton.dataset.printExcelTicket); return; }
    const printRecordButton = e.target.closest('[data-print-record]');
    if (printRecordButton) { printRecordTicket(printRecordButton.dataset.printRecord); return; }
    const deleteButton = e.target.closest('[data-delete-record]');
    if (deleteButton) { deleteRecord(deleteButton.dataset.deleteRecord); return; }
    if (e.target.closest('[data-delete-all-records]')) { deleteAllRecords(); return; }
    const exportButton = e.target.closest('[data-export-ticket]');
    if (exportButton) { exportTicketExcel(exportButton.dataset.exportTicket); return; }
    const ticketButton = e.target.closest('[data-ticket]');
    if (ticketButton) { const r=records.find(x=>x.id===ticketButton.dataset.ticket); if(r)openTicket(r); }
  });
  $('saveSettings').addEventListener('click',()=>{settings.systemName=$('systemName').value.trim()||'Weighbridge 120T';writeJSON(SETTINGS_KEY,settings);document.title=settings.systemName+' | نظام إدارة البسكول';$('settingsMessage').textContent='تم حفظ الإعدادات.';showToast('تم حفظ الإعدادات');});
  $('clearData').addEventListener('click',deleteAllRecords);
  $('systemName').value=settings.systemName||'Weighbridge 120T';
  renderDeviceExplorer();

  function setAuthPanel(name) {
    $('authLoginPanel').hidden = name !== 'login';
    $('authChangePanel').hidden = name !== 'change';
    $('authLoginMessage').textContent = '';
    $('authChangeMessage').textContent = '';
    if (name === 'login') setTimeout(() => $('authIdentifier').focus(), 0);
    if (name === 'change') setTimeout(() => $('authNewPassword').focus(), 0);
  }


  function openAccountSettings() {
    if (!activeUser) return;
    $('accountDisplayName').value = activeUser.displayName || '';
    $('accountNewPassword').value = '';
    $('accountNewPasswordConfirm').value = '';
    $('accountSettingsMessage').textContent = '';
    $('accountSettingsMessage').classList.remove('is-error');
    $('accountSettingsModal').classList.add('open');
    $('accountDisplayName').focus();
  }

  function closeAccountSettings() {
    $('accountSettingsModal').classList.remove('open');
  }

  $('accountSettingsButton').addEventListener('click', openAccountSettings);
  $('operatorAccountSettingsButton').addEventListener('click', openAccountSettings);
  $('closeAccountSettings').addEventListener('click', closeAccountSettings);
  $('cancelAccountSettings').addEventListener('click', closeAccountSettings);
  $('accountSettingsModal').addEventListener('click', event => {
    if (event.target === $('accountSettingsModal')) closeAccountSettings();
  });
  $('accountSettingsForm').addEventListener('submit', async event => {
    event.preventDefault();
    const displayName = $('accountDisplayName').value.trim();
    const password = $('accountNewPassword').value;
    const confirmation = $('accountNewPasswordConfirm').value;
    const message = $('accountSettingsMessage');
    message.classList.remove('is-error');
    if (displayName.length < 2) {
      message.textContent = 'اكتب اسمًا صحيحًا من حرفين على الأقل.';
      message.classList.add('is-error');
      $('accountDisplayName').focus();
      return;
    }
    if (password && password.length < 3) {
      message.textContent = 'كلمة المرور الجديدة يجب ألا تقل عن 3 أحرف.';
      message.classList.add('is-error');
      $('accountNewPassword').focus();
      return;
    }
    if (password !== confirmation) {
      message.textContent = 'تأكيد كلمة المرور غير مطابق.';
      message.classList.add('is-error');
      $('accountNewPasswordConfirm').focus();
      return;
    }
    const submit = $('saveAccountSettings');
    submit.disabled = true;
    message.textContent = 'جارٍ حفظ التغييرات...';
    try {
      const updatedUser = await window.desktopBridge.updateAccount({ displayName, password });
      activeUser = updatedUser;
      $('sessionUserName').textContent = (activeUser.role === 'supervisor' ? 'المشرف: ' : 'المستخدم: ') + activeUser.displayName;
      closeAccountSettings();
      showToast('تم تحديث بيانات الحساب فورًا');
    } catch (error) {
      message.textContent = error.message || 'تعذر تحديث بيانات الحساب.';
      message.classList.add('is-error');
    } finally {
      submit.disabled = false;
    }
  });

  function setAuthMessage(panel, message, isError = true) {
    const target = panel === 'change' ? $('authChangeMessage') : $('authLoginMessage');
    target.textContent = message;
    target.classList.toggle('is-error', isError);
  }

  async function populateSupervisorUsers() {
    if (activeUser?.role !== 'supervisor') return;
    try {
      const users = await window.desktopBridge.listUsers();
      const select = $('supervisorReportFilter');
      select.innerHTML = '<option value="all">كل المستخدمين</option>';
      users.forEach(user => {
        const option = document.createElement('option');
        option.value = user.id;
        option.textContent = user.displayName;
        select.appendChild(option);
      });
      renderReports();
      renderSupervisorUserManagement(users);
    } catch (error) {
      showToast('تعذر تحميل قائمة المستخدمين: ' + error.message);
    }
  }

  function renderSupervisorUserManagement(users) {
    const body = $('supervisorUsersTable');
    if (!body) return;
    if (!users.length) {
      body.innerHTML = '<tr class="empty-row"><td colspan="3">لا يوجد مستخدمون حتى الآن</td></tr>';
      return;
    }
    body.innerHTML = users.map(user => {
      const status = user.isActive ? '<span class="user-state is-active">نشط</span>' : '<span class="user-state is-disabled">موقوف</span>';
      const activeAction = user.isActive
        ? '<button class="table-action" data-user-toggle="'+esc(user.id)+'" data-active="0">إيقاف</button>'
        : '<button class="table-action" data-user-toggle="'+esc(user.id)+'" data-active="1">تفعيل</button>';
      return '<tr><td><strong>'+esc(user.displayName)+'</strong></td><td>'+status+'</td><td><div class="table-actions"><button class="table-action" data-user-password="'+esc(user.id)+'" data-user-name="'+esc(user.displayName)+'">تغيير كلمة المرور</button>'+activeAction+'<button class="table-action delete-row-action" data-user-delete="'+esc(user.id)+'" data-user-name="'+esc(user.displayName)+'">حذف</button></div></td></tr>';
    }).join('');
  }

  let supervisorPasswordResetUserId = null;

  function resetSupervisorPasswordVisibility() {
    ['supervisorResetPassword', 'supervisorResetPasswordConfirm'].forEach(id => {
      $(id).type = 'password';
    });
    document.querySelectorAll('#supervisorResetPasswordModal [data-toggle-password]').forEach(toggle => {
      toggle.setAttribute('aria-pressed', 'false');
      toggle.setAttribute('aria-label', 'إظهار كلمة المرور');
    });
  }

  function openSupervisorPasswordResetModal(userId, userName) {
    if (activeUser?.role !== 'supervisor') return;
    supervisorPasswordResetUserId = userId;
    $('supervisorResetPasswordForm').reset();
    resetSupervisorPasswordVisibility();
    $('supervisorResetPasswordUser').textContent = userName || 'المستخدم';
    $('supervisorResetPasswordMessage').textContent = '';
    $('supervisorResetPasswordMessage').classList.remove('is-error');
    $('saveSupervisorResetPassword').disabled = false;
    $('supervisorResetPasswordModal').classList.add('open');
    $('supervisorResetPassword').focus();
  }

  function closeSupervisorPasswordResetModal() {
    $('supervisorResetPasswordModal').classList.remove('open');
    $('supervisorResetPasswordForm').reset();
    resetSupervisorPasswordVisibility();
    $('supervisorResetPasswordMessage').textContent = '';
    $('supervisorResetPasswordMessage').classList.remove('is-error');
    supervisorPasswordResetUserId = null;
    $('saveSupervisorResetPassword').disabled = false;
  }

  $('supervisorUsersTable')?.addEventListener('click', async event => {
    if (activeUser?.role !== 'supervisor') return;
    const passwordButton = event.target.closest('[data-user-password]');
    const toggleButton = event.target.closest('[data-user-toggle]');
    const deleteButton = event.target.closest('[data-user-delete]');
    try {
      if (passwordButton) {
        openSupervisorPasswordResetModal(
          passwordButton.dataset.userPassword,
          passwordButton.dataset.userName || 'المستخدم'
        );
        return;
      }
      if (toggleButton) {
        const active = toggleButton.dataset.active === '1';
        const userId = toggleButton.dataset.userToggle;
        if (!window.confirm(active ? 'هل تريد تفعيل هذا الحساب؟' : 'هل تريد إيقاف هذا الحساب ومنعه من تسجيل الدخول؟')) return;
        await window.desktopBridge.setUserActive({ userId, active });
        await populateSupervisorUsers();
        showToast(active ? 'تم تفعيل الحساب' : 'تم إيقاف الحساب');
        return;
      }
      if (deleteButton) {
        const userId = deleteButton.dataset.userDelete;
        const userName = deleteButton.dataset.userName || 'المستخدم';
        if (!window.confirm('هل تريد حذف حساب ' + userName + ' نهائيًا؟ ستظل عمليات الوزن القديمة محفوظة في قاعدة البيانات.')) return;
        await window.desktopBridge.deleteUser({ userId });
        await populateSupervisorUsers();
        showToast('تم حذف حساب المستخدم');
      }
    } catch (error) {
      showToast(error.message || 'تعذر تنفيذ الإجراء');
    }
  });

  $('closeSupervisorResetPassword').addEventListener('click', closeSupervisorPasswordResetModal);
  $('cancelSupervisorResetPassword').addEventListener('click', closeSupervisorPasswordResetModal);
  $('supervisorResetPasswordModal').addEventListener('click', event => {
    if (event.target === $('supervisorResetPasswordModal')) closeSupervisorPasswordResetModal();
  });

  $('supervisorResetPasswordForm').addEventListener('submit', async event => {
    event.preventDefault();
    if (activeUser?.role !== 'supervisor' || !supervisorPasswordResetUserId) return;

    const password = $('supervisorResetPassword').value;
    const confirmation = $('supervisorResetPasswordConfirm').value;
    const message = $('supervisorResetPasswordMessage');
    const submit = $('saveSupervisorResetPassword');
    message.classList.remove('is-error');

    if (password.length < 3 || password.length > 128) {
      message.textContent = 'كلمة المرور يجب أن تكون من 3 إلى 128 حرفًا.';
      message.classList.add('is-error');
      $('supervisorResetPassword').focus();
      return;
    }
    if (password !== confirmation) {
      message.textContent = 'تأكيد كلمة المرور غير مطابق.';
      message.classList.add('is-error');
      $('supervisorResetPasswordConfirm').focus();
      return;
    }

    submit.disabled = true;
    message.textContent = 'جارٍ حفظ كلمة المرور الجديدة...';
    try {
      await window.desktopBridge.resetUserPassword({
        userId: supervisorPasswordResetUserId,
        password
      });
      closeSupervisorPasswordResetModal();
      await populateSupervisorUsers();
      showToast('تم تغيير كلمة المرور، وسيُطلب من المستخدم تغييرها عند دخوله التالي');
    } catch (error) {
      message.textContent = error.message || 'تعذر تغيير كلمة المرور.';
      message.classList.add('is-error');
    } finally {
      submit.disabled = false;
    }
  });

  function resetSupervisorUserPasswordVisibility() {
    $('supervisorUserPassword').type = 'password';
    const toggle = document.querySelector('#supervisorUserModal [data-toggle-password="supervisorUserPassword"]');
    if (toggle) {
      toggle.setAttribute('aria-pressed', 'false');
      toggle.setAttribute('aria-label', 'إظهار كلمة المرور');
    }
  }

  function openSupervisorUserModal() {
    if (activeUser?.role !== 'supervisor') return;
    $('supervisorUserForm').reset();
    resetSupervisorUserPasswordVisibility();
    const message = $('supervisorUserMessage');
    message.textContent = '';
    message.classList.remove('is-error');
    $('supervisorUserModal').classList.add('open');
    $('supervisorUserDisplayName').focus();
  }

  function closeSupervisorUserModal() {
    $('supervisorUserModal').classList.remove('open');
    $('supervisorUserForm').reset();
    resetSupervisorUserPasswordVisibility();
    $('supervisorUserMessage').textContent = '';
    $('supervisorUserMessage').classList.remove('is-error');
  }

  $('supervisorAddUser').addEventListener('click', openSupervisorUserModal);
  $('closeSupervisorUser').addEventListener('click', closeSupervisorUserModal);
  $('cancelSupervisorUser').addEventListener('click', closeSupervisorUserModal);
  $('supervisorUserModal').addEventListener('click', event => {
    if (event.target === $('supervisorUserModal')) closeSupervisorUserModal();
  });
  $('supervisorUserForm').addEventListener('submit', async event => {
    event.preventDefault();
    if (activeUser?.role !== 'supervisor') return;

    const displayName = $('supervisorUserDisplayName').value.trim();
    const password = $('supervisorUserPassword').value;
    const message = $('supervisorUserMessage');
    message.classList.remove('is-error');

    if (displayName.length < 2 || displayName.length > 80) {
      message.textContent = 'اكتب اسمًا ظاهرًا من حرفين إلى 80 حرفًا.';
      message.classList.add('is-error');
      $('supervisorUserDisplayName').focus();
      return;
    }
    if (password.length < 3 || password.length > 128) {
      message.textContent = 'كلمة المرور يجب أن تكون من 3 إلى 128 حرفًا.';
      message.classList.add('is-error');
      $('supervisorUserPassword').focus();
      return;
    }
    const submit = $('saveSupervisorUser');
    submit.disabled = true;
    message.textContent = 'جارٍ إنشاء حساب المستخدم...';
    try {
      const createdUser = await window.desktopBridge.addUser({ displayName, password });
      closeSupervisorUserModal();
      await populateSupervisorUsers();
      showToast('تم إنشاء حساب ' + createdUser.displayName + ' بنجاح');
    } catch (error) {
      message.textContent = error.message || 'تعذر إنشاء حساب المستخدم.';
      message.classList.add('is-error');
    } finally {
      submit.disabled = false;
    }
  });

  function configureRoleUI() {
    const isSupervisor = activeUser?.role === 'supervisor';
    const isOperator = activeUser?.role === 'operator';
    document.documentElement.classList.toggle('operator-dashboard-only', isOperator);
    document.documentElement.classList.toggle('supervisor-dashboard-only', isSupervisor);
    const supervisorViews = ['dashboard', 'reports', 'user-management', 'customers', 'layout-settings'];
    document.querySelectorAll('.nav-link').forEach(button => {
      button.hidden = isSupervisor
        ? !supervisorViews.includes(button.dataset.view)
        : (isOperator && button.dataset.view !== 'dashboard');
    });
    document.querySelectorAll('.view').forEach(view => {
      view.hidden = isSupervisor
        ? !supervisorViews.includes(view.id.replace('view-', ''))
        : (isOperator && view.id !== 'view-dashboard');
    });
    $('supervisorReportControls').hidden = !isSupervisor;
    $('supervisorAddRecord').hidden = true;
    $('supervisorAddUser').hidden = !isSupervisor;
    $('accountSettingsButton').hidden = !isSupervisor;
    $('operatorAccountSettingsButton').hidden = !isOperator;
    $('openExcelFile').hidden = !isSupervisor;
    $('chooseExcelFile').hidden = !isSupervisor;
    $('clearData').hidden = isSupervisor;
    document.querySelectorAll('[data-delete-all-records]').forEach(button => { button.hidden = !isSupervisor; });
    $('sessionUserName').textContent = isSupervisor
      ? 'المشرف: ' + activeUser.displayName
      : 'المستخدم: ' + activeUser.displayName;
    $('sessionUserName').hidden = false;
    $('logoutButton').hidden = false;
    $('operatorLogoutButton').hidden = !isOperator;
    switchView('dashboard');
    renderConfiguredWeightForms();
    if (isSupervisor) {
      setSupervisorModalDateTime();
      updateSupervisorNetPreview();
      populateSupervisorUsers();
      renderLayoutEditors();
    }
  }

  async function enterAuthenticatedApp(user) {
    activeUser = user;
    if (user.mustChangePassword) {
      $('authGate').hidden = false;
      setAuthPanel('change');
      return;
    }
    records = readJSON(STORAGE_KEY, []);
    $('authGate').hidden = true;
    document.documentElement.classList.remove('desktop-auth-required');
    configureRoleUI();
    renderAll();
    await refreshExcelSyncStatus();
    if (user.role === 'operator') startSerialMonitoring?.();
  }

  async function initializeAuthentication() {
    if (!desktop) {
      document.documentElement.classList.remove('desktop-auth-required');
      $('authGate').hidden = true;
      return;
    }
    $('authGate').hidden = false;
    try {
      await window.desktopBridge.getAuthStatus();
      setAuthPanel('login');
    } catch (error) {
      setAuthPanel('login');
      setAuthMessage('login', 'تعذر التحقق من إعداد الحسابات: ' + error.message);
    }
  }

  document.querySelectorAll('[data-toggle-password]').forEach(toggle => {
    toggle.addEventListener('click', () => {
      const field = $(toggle.dataset.togglePassword);
      if (!field) return;
      const showing = field.type === 'password';
      field.type = showing ? 'text' : 'password';
      toggle.setAttribute('aria-pressed', String(showing));
      toggle.setAttribute('aria-label', showing ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور');
      field.focus();
    });
  });

  $('authLoginForm').addEventListener('submit', async event => {
    event.preventDefault();
    const submit = $('authLoginSubmit');
    submit.disabled = true;
    setAuthMessage('login', 'جارٍ التحقق من بيانات الدخول...', false);
    try {
      const user = await window.desktopBridge.login({
        identifier: $('authIdentifier').value.trim(),
        password: $('authPassword').value
      });
      $('authPassword').value = '';
      await enterAuthenticatedApp(user);
    } catch (error) {
      const loginError = String(error?.message || error || '');
      const normalizedLoginError = loginError.toLowerCase();
      const technicalLoginError = normalizedLoginError.includes('api/login')
        || normalizedLoginError.includes('unexpected end of json input')
        || normalizedLoginError.includes('json.parse')
        || normalizedLoginError.includes('syntaxerror');
      const friendlyMessage = technicalLoginError
        ? 'اسم المستخدم أو كلمة المرور غير صحيحة، برجاء التأكد من البيانات والمحاولة مرة أخرى.'
        : (loginError || 'تعذر تسجيل الدخول. حاول مرة أخرى.');
      setAuthMessage('login', friendlyMessage);
    } finally {
      submit.disabled = false;
    }
  });

  $('authChangeForm').addEventListener('submit', async event => {
    event.preventDefault();
    const password = $('authNewPassword').value;
    if (password.length < 3) {
      setAuthMessage('change', 'كلمة المرور الجديدة يجب ألا تقل عن 3 أحرف.');
      return;
    }
    if (password !== $('authNewPasswordConfirm').value) {
      setAuthMessage('change', 'تأكيد كلمة المرور غير مطابق.');
      return;
    }
    const submit = $('authChangeSubmit');
    submit.disabled = true;
    setAuthMessage('change', 'جارٍ تحديث كلمة المرور...', false);
    try {
      const user = await window.desktopBridge.changePassword({ password });
      $('authNewPassword').value = '';
      $('authNewPasswordConfirm').value = '';
      await enterAuthenticatedApp(user);
    } catch (error) {
      setAuthMessage('change', error.message || 'تعذر تحديث كلمة المرور.');
    } finally {
      submit.disabled = false;
    }
  });

  $('logoutButton').addEventListener('click', async () => {
    try { stopSerialMonitoring?.(); } catch {}
    try { await window.desktopBridge.logout(); } catch {}
    activeUser = null;
    records = [];
    activeRecord = null;
    ticketSaved = false;
    $('firstWeightInput').value = '';
    $('secondWeightInput').value = '';
    $('captureWeight').disabled = false;
    $('captureWeight').textContent = 'حفظ';
    rawScaleWeight = null;
    activeWeightSource = 'waiting';
    $('ticketModal').classList.remove('open');
    $('sessionUserName').hidden = true;
    $('logoutButton').hidden = true;
    $('operatorLogoutButton').hidden = true;
    $('accountSettingsButton').hidden = true;
    $('operatorAccountSettingsButton').hidden = true;
    $('supervisorAddRecord').hidden = true;
    $('supervisorAddUser').hidden = true;
    closeSupervisorUserModal();
    closeAccountSettings();
    closeSupervisorAddModal();
    document.documentElement.classList.remove('operator-dashboard-only');
    document.documentElement.classList.add('desktop-auth-required');
    $('authGate').hidden = false;
    $('authPassword').value = '';
    $('authNewPassword').value = '';
    $('authNewPasswordConfirm').value = '';
    setAuthPanel('login');
  });

  $('operatorLogoutButton').addEventListener('click', () => $('logoutButton').click());

  $('supervisorReportFilter').addEventListener('change', renderReports);
  initializeAuthentication();
  setWeight(liveWeight);setStability(true);updateCaptureUI();renderAll();
})();