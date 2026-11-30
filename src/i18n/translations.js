export const translations = {
  en: {
    // Common
    loading: "Loading...",
    error: "Error",
    cancel: "Cancel",
    submit: "Submit",
    clear: "Clear",
    edit: "Edit",

    // Header / Navigation
    community: "COMMUNITY",
    history: "HISTORY",
    about: "ABOUT",
    github: "GITHUB",

    // Mode buttons
    manual: "Manual",
    auto: "Auto",
    autoAI: "Auto AI",

    // Page navigation
    pageNumber: "Current page",
    position: "Position",
    currentPosition: "Current Position",
    editPage: "Edit page number",

    // Quick select buttons
    quickStart: "0%",
    quickStartTitle: "Start from 0%",
    quickMiddle: "50%",
    quickMiddleTitle: "Middle of range",
    quickEnd: "100%",
    quickEndTitle: "End of range",
    quickInput: "Input",
    quickInputTitle: "Enter percentage manually",

    // Page controls
    prevKeys: "Previous",
    nextKeys: "Next",

    // Balance labels
    currentBalance: "Current",
    historyBalance: "History",
    totalReceived: "History",
    finalBalance: "Active",

    // Balance display
    balancesBTC: "BTC",
    currentBalances: "Current: {amount} BTC",
    historyBalances: "History: {amount} BTC",

    // Address labels
    walletAddress: "Wallet Address",
    compressedAddress: "Compressed Wallet Address",
    privateKey: "Private Key",
    openExplorer: "Open in explorer",
    puzzleWithdrawWarning: "Do not send a normal transaction from this address. Once it reaches the public mempool, the public key becomes visible and bots compute the private key within seconds, then replace your transaction with a higher fee. Withdraw with a single transaction sent straight to a miner, bypassing the mempool (for example MARA Slipstream). Do not paste this key anywhere and do not sign anything with it.",
    copy: "Copy",

    // Loading messages
    checkingBalances: "Checking balances...",
    requestingGPT: "Requesting GPT for page generation...",
    generatingAI: "Generating page using AI method...",

    // Info messages
    manualModeInfo: "Press 'Start' to scan a random page once, or select a page (arrows, slider or manual input) and then press 'Start'.",
    autoModeInfo: "Automatically generating pages until a positive balance is found. All pages with any balance history will be saved.",
    autoAIModeInfo: "AI-powered page generation and scanning...",
    generatedPage: "Generated random page:",
    aiGenerationMode: "AI-powered automatic page generation mode",

    // AI method descriptions
    aiMethodEarlyMining: "Early mining period, Satoshi's first page",
    aiMethodDateBased: "Year of Bitcoin creation",
    aiMethodSimpleSequence: "Simple sequence",
    aiMethodPopularSequence: "Popular sequence",
    aiMethodRepeatingPattern: "Repeating pattern",
    aiMethodMtGoxEra: "Mt.Gox period",
    aiMethodBubble2013: "First Bitcoin bubble",
    aiMethodRoundNumber: "Round number",
    aiMethodMillionMark: "Million mark",

    // History
    historyTitle: "History",
    historyEmpty: "You haven't found any addresses with balance history or positive balance yet.",
    historyEmptySubtext: "Keep scanning - luck will surely smile upon you!",
    historyLoading: "Loading history...",
    historyEnd: "End of history reached",
    historyTabPages: "Pages",
    historyTabPuzzles: "Puzzles",
    historyPuzzlesEmpty: "No puzzle finds yet. Solved keys appear here and are kept locally.",

    // Results
    resultsTitle: "Results",
    showResults: "Results",
    noResults: "No results to display",

    // Status messages
    locked: "{seconds} sec",

    // Buttons
    start: "Start",
    stop: "Stop",

    // Balance found messages
    balanceFound: "BALANCE FOUND!",
    searchStopped: "Search stopped automatically",

    // Fullscreen balance found messages
    foundBalanceTitle: "REAL BITCOINS FOUND!",
    foundBalanceDescription: "Congratulations! You found a Bitcoin address with a positive balance!",
    foundBalanceAmount: "Found balance:",
    foundBalanceHistory: "Total history:",
    foundBalanceInstructions: "What to do next:",
    foundBalanceStep1: "Go to Guarda.com",
    foundBalanceStep2: "Create or open a wallet",
    foundBalanceStep3: "Find the 'Import Private Key' function",
    foundBalanceStep4: "Enter the private key of the found address",
    foundBalanceStep5: "Confirm import and get access to funds",
    foundBalanceWarning: "Warning: Never share your private key with strangers!",
    foundBalanceShowDetails: "Show address details",
    foundBalanceOpenHistory: "Open search history",
    foundBalanceHistoryTip: "Tip: You can always return to the found address via the 'History' button in the main menu!",

    // Sounds
    soundError: "Sound cannot be played (user interaction required)",
    soundCreateError: "Error creating audio",
    soundEnable: "Enable sound",
    soundDisable: "Disable sound",

    // Errors
    dataError: "Error: missing data for display",

    // Percentages
    percent: "%",

    // Numbers
    page: "Page",
    addresses: "addresses",
    addressesCount: "256 addresses BTC",
    pageDescription: "Each page contains 128 addresses.",
    pageRangeHint: "Enter page number ({{min}} - {{max}})",
    more: "more",

    // Modal dialogs
    pageInputTitle: "Enter Page Number",
    pageInputDescription: "Enter the page number you want to scan:",
    percentageInputTitle: "Enter Percentage",
    percentageInputDescription: "Enter the percentage (0-100) to set position:",
    charsEntered: "Entered: {count}/{max}",
    enterPageNumber: "Enter page number",
    enterPercentage: "Enter percentage",
    confirm: "Confirm",
    close: "Close",
    pageRangeLabel: "Page range:",
    percentageRangeInfo: "Enter a value between 0 and 100 with up to 8 decimal places",

    // Search patterns (for GPT)
    searchPatterns: {
      sequential: "Sequential keys (0001, 0002, 0003...)",
      repeating: "Repeating digits (1111, 2222, 3333...)",
      dateBased: "Date-based keys (2011, 2012, 2013...)",
      wordBased: "Word-based keys (password, bitcoin...)",
      earlyMining: "Early mining keys (2009-2011)",
      mtGoxLeak: "Mt.Gox leak keys",
      brainWallet: "Brain wallet keys (simple passwords)"
    },
    from: "from",
    to: "to",

    // Mode switcher
    pagesMode: "Pages",

    // Puzzle Mode
    puzzleMode: "Puzzle",
    targetAddress: "Target",
    reward: "Reward",
    keysChecked: "Keys checked",
    speed: "Speed",
    keysPerSec: "keys/sec",
    progress: "Progress",
    puzzleSolved: "PUZZLE SOLVED!",
    puzzleInfo: "Bitcoin Puzzles are real addresses with known key ranges. Find the key - claim the reward!",
    puzzleSearchModeLabel: "Search mode",
    puzzleModeRandom: "Random",
    puzzleModeSequential: "Sequential",
    puzzleStartFrom: "Start from",
    puzzleThreads: "Threads",
    puzzleIntensity: "Intensity",
    puzzleIntensityEco: "Eco",
    puzzleIntensityNormal: "Normal",
    puzzleIntensityTurbo: "Turbo",
    puzzleIntensityEcoHint: "Big pauses between batches (~15% CPU/core)",
    puzzleIntensityNormalHint: "Small pauses (~50% CPU/core)",
    puzzleIntensityTurboHint: "No pauses, full speed (~100% CPU/core)",
    puzzleSearchModeInfo: "Random — jumps to random keys across the range (no progress bar, but may get lucky early). Sequential — scans keys in order from a start point (shows progress, full coverage over time).",
    puzzleIntensityInfo: "Eco — big pauses, ~15% CPU per core. Normal — small pauses, ~50%. Turbo — no pauses, full speed (~100% CPU per core).",
    puzzlePauseWhenHidden: "Slow down when tab is in background",
    puzzleProgress: "Progress",
    puzzleDevice: "Device",
    puzzleDeviceCpu: "CPU",
    puzzleDeviceGpu: "GPU",
    puzzleDeviceInfo: "CPU: runs on processor cores, you choose how many threads. GPU: runs in the native OpenCL engine started by the local server, thousands of times faster (without the engine it falls back to WebGPU in the browser). Before every GPU search a self-test plants known keys and checks that the card finds them.",
    puzzleGpuUnavailable: "No GPU engine available: the native engine is not installed and this browser has no WebGPU.",
    puzzleGpuSmallRange: "This range is too small for the GPU.",
    puzzleGpuStarting: "Starting the GPU and running the self-test...",
    puzzleThreadsUnit: "threads",
    puzzleSearchError: "Search stopped: {error}",
    puzzleEtaFull: "Full range at this speed: {time}",
    unitSeconds: "sec",
    unitMinutes: "min",
    unitHours: "h",
    unitDays: "days",
    unitYears: "years",
    unitThousandYears: "thousand years",
    unitMillionYears: "million years",
    unitBillionYears: "billion years",
    journalPerSec: "keys/s",
    journalCoverage: "Checked in earlier sessions: {total} keys ({percent}% of the range). They will not be checked again",
    puzzleCoveredTotal: "Checked in all sessions: {total} keys, {percent}% of the range. No key is checked twice",
    journalStart: "Start: {puzzle}, {device}, mode: {mode}",
    journalEngineCpu: "CPU: {threads} threads",
    journalEngineGpu: "Engine ready: {device} ({backend}), {threads} GPU threads",
    journalSelftest: "Self-test passed: {cases} of {cases} planted keys found in {seconds} s",
    journalPosition: "Searching from {percent}% of the range (key {key})",
    journalSpeed: "Speed: {speed}",
    journalSummary: "Last {period}: {keys} keys, average {speed}. Total {total}",
    journalSpeedDrop: "Speed dropped to {speed} (was {base}). Another program may be using the device",
    journalSpeedBack: "Speed is back: {speed} (was low for {period})",
    journalGpuHot: "The graphics card is hot: {temp}°C",
    journalGpuCool: "The graphics card cooled down: {temp}°C",
    journalIntensity: "Intensity: {name}",
    journalStopped: "Stopped: {total} keys in {period}",
    journalRangeDone: "The whole range is checked: {total} keys, the key is not here",
    journalFound: "KEY FOUND for {address}. See the window with the key",
    journalChipTime: "Search time",
    journalChipPosition: "Position in the range",
    journalChipTemp: "Graphics card temperature",
    journalChipPower: "Graphics card power draw",
    journalChipLoad: "Graphics card load",

    // Intro/About modal
    introWhatIsThis: "What is this?",
    introDescription: "BitKeys is a tool for searching Bitcoin addresses with balance in the private key space.",
    introHowItWorks: "How does it work?",
    introManualMode: "Manual mode:",
    introManualModeDesc: "Select a page and scan it",
    introAutoMode: "Auto mode:",
    introAutoModeDesc: "Automatically scans random pages",
    introPuzzleMode: "Puzzle mode:",
    introPuzzleModeDesc: "Search for keys to Bitcoin Puzzle addresses with real rewards",
    introWhatHappens: "What happens when found?",
    introWhatHappensDesc: "All found addresses with balance or history are automatically saved in history. Each page contains 128 addresses.",
    introSecurity: "Security:",
    introSecurityDesc: "The app runs locally in your browser. Private keys are never sent to servers.",
    introImportant: "Important:",
    introImportantDesc: "This project is created for educational purposes only. Never spend the bitcoins you find — they may belong to someone else (e.g., Satoshi Nakamoto)!",
    introStartBtn: "Got it, let's start!"
  },

  ru: {
    // Common
    loading: "Загрузка...",
    error: "Ошибка",
    cancel: "Отмена",
    submit: "Подтвердить",
    clear: "Очистить",
    edit: "Редактировать",

    // Header / Navigation
    community: "Сообщество",
    history: "История",
    about: "Что это",
    github: "GitHub",

    // Mode buttons
    manual: "Ручной",
    auto: "Авто",
    autoAI: "Авто ИИ",

    // Page navigation
    pageNumber: "Текущая страница",
    position: "Позиция",
    currentPosition: "Текущая позиция",
    editPage: "Редактировать номер страницы",

    // Quick select buttons
    quickStart: "0%",
    quickStartTitle: "Начать с 0%",
    quickMiddle: "50%",
    quickMiddleTitle: "Середина диапазона",
    quickEnd: "100%",
    quickEndTitle: "Конец диапазона",
    quickInput: "Ввод",
    quickInputTitle: "Ввести процент вручную",

    // Page controls
    prevKeys: "Назад",
    nextKeys: "Вперед",

    // Balance labels
    currentBalance: "Текущий",
    historyBalance: "История",
    totalReceived: "По истории",
    finalBalance: "Активно",

    // Balance display
    balancesBTC: "BTC",
    currentBalances: "Текущие: {amount} BTC",
    historyBalances: "По истории: {amount} BTC",

    // Address labels
    walletAddress: "Адрес кошелька",
    compressedAddress: "Адрес кошелька Compressed",
    privateKey: "Приватный ключ",
    openExplorer: "Открыть в эксплорере",
    puzzleWithdrawWarning: "Не отправляйте обычную транзакцию с этого адреса. Как только она попадёт в общий мемпул, публичный ключ станет виден, и боты за секунды вычислят приватный ключ и перебьют вашу транзакцию большей комиссией. Выводите одной транзакцией напрямую майнеру в обход мемпула (например, MARA Slipstream). Никуда не вставляйте этот ключ и ничего им не подписывайте.",
    copy: "Копировать",

    // Loading messages
    checkingBalances: "Проверяю балансы...",
    requestingGPT: "Запрашиваем GPT для генерации страниц...",
    generatingAI: "Генерируем страницу по методу ИИ...",

    // Info messages
    manualModeInfo: "Нажмите «Старт» для однократного сканирования случайной страницы, или выберите страницу (стрелки, бегунок, ввод) и нажмите «Старт».",
    autoModeInfo: "Генерация страниц будет продолжаться автоматически, пока не будет найден положительный баланс. Все найденные страницы даже с историей будут сохранены.",
    autoAIModeInfo: "Авто-поиск с ИИ",
    generatedPage: "Сгенерирована случайная страница:",
    aiGenerationMode: "Режим автоматической генерации страниц с помощью ИИ",

    // AI method descriptions
    aiMethodEarlyMining: "Самая первая страница, период майнинга Сатоши",
    aiMethodDateBased: "Год создания Bitcoin",
    aiMethodSimpleSequence: "Простая последовательность",
    aiMethodPopularSequence: "Популярная последовательность",
    aiMethodRepeatingPattern: "Повторяющийся паттерн",
    aiMethodMtGoxEra: "Период Mt.Gox",
    aiMethodBubble2013: "Первый пузырь биткоина",
    aiMethodRoundNumber: "Круглое число",
    aiMethodMillionMark: "Миллионная отметка",

    // History
    historyTitle: "История",
    historyEmpty: "Вы пока что не нашли ни одного адреса с историей баланса или положительным балансом.",
    historyEmptySubtext: "Продолжайте сканирование - удача обязательно улыбнется!",
    historyLoading: "Загрузка истории...",
    historyEnd: "Достигнут конец истории",
    historyTabPages: "Страницы",
    historyTabPuzzles: "Пазлы",
    historyPuzzlesEmpty: "Находок пазлов пока нет. Решённые ключи появятся здесь и сохранятся локально.",

    // Results
    resultsTitle: "Результаты",
    showResults: "Результаты",
    noResults: "Нет результатов для отображения",

    // Status messages
    locked: "{seconds} сек",

    // Buttons
    start: "Старт",
    stop: "Стоп",

    // Balance found messages
    balanceFound: "БАЛАНС НАЙДЕН!",
    searchStopped: "Поиск остановлен автоматически",

    // Fullscreen balance found messages
    foundBalanceTitle: "НАЙДЕНЫ РЕАЛЬНЫЕ БИТКОИНЫ!",
    foundBalanceDescription: "Поздравляем! Вы нашли Bitcoin-адрес с положительным балансом!",
    foundBalanceAmount: "Найденный баланс:",
    foundBalanceHistory: "Общая история:",
    foundBalanceInstructions: "Что делать дальше:",
    foundBalanceStep1: "Перейдите на Guarda.com",
    foundBalanceStep2: "Создайте или откройте кошелек",
    foundBalanceStep3: "Найдите функцию 'Импорт приватного ключа'",
    foundBalanceStep4: "Введите приватный ключ найденного адреса",
    foundBalanceStep5: "Подтвердите импорт и получите доступ к средствам",
    foundBalanceWarning: "Внимание: Никогда не делитесь приватным ключом с посторонними!",
    foundBalanceShowDetails: "Показать детали адреса",
    foundBalanceOpenHistory: "Открыть историю поиска",
    foundBalanceHistoryTip: "Совет: Вы всегда можете вернуться к найденному адресу через кнопку 'История' в главном меню!",

    // Sounds
    soundError: "Звук не может быть воспроизведен (требуется взаимодействие пользователя)",
    soundCreateError: "Ошибка создания аудио",
    soundEnable: "Включить звук",
    soundDisable: "Отключить звук",

    // Errors
    dataError: "Ошибка: отсутствуют данные для отображения",

    // Percentages
    percent: "%",

    // Numbers
    page: "Страница",
    addresses: "адресов",
    addressesCount: "256 адресов BTC",
    pageDescription: "Каждая страница содержит 128 адресов.",
    pageRangeHint: "Введите номер страницы ({{min}} - {{max}})",
    more: "ещё",

    // Modal dialogs
    pageInputTitle: "Ввести номер страницы",
    pageInputDescription: "Введите номер страницы для сканирования:",
    percentageInputTitle: "Ввести процент",
    percentageInputDescription: "Введите процент (0-100) для установки позиции:",
    charsEntered: "Введено: {count}/{max}",
    enterPageNumber: "Введите номер страницы",
    enterPercentage: "Введите процент",
    confirm: "Подтвердить",
    close: "Закрыть",
    pageRangeLabel: "Диапазон страниц:",
    percentageRangeInfo: "Введите значение от 0 до 100 с до 8 знаков после запятой",

    // Search patterns (for GPT)
    searchPatterns: {
      sequential: "Последовательные ключи (0001, 0002, 0003...)",
      repeating: "Повторяющиеся цифры (1111, 2222, 3333...)",
      dateBased: "Ключи на основе дат (2011, 2012, 2013...)",
      wordBased: "Ключи на основе слов (password, bitcoin...)",
      earlyMining: "Ранние ключи майнинга (2009-2011)",
      mtGoxLeak: "Ключи из утечек Mt.Gox",
      brainWallet: "Brain wallet ключи (простые пароли)"
    },
    from: "от",
    to: "до",

    // Mode switcher
    pagesMode: "Страницы",

    // Puzzle Mode
    puzzleMode: "Puzzle",
    targetAddress: "Цель",
    reward: "Награда",
    keysChecked: "Проверено ключей",
    speed: "Скорость",
    keysPerSec: "ключей/сек",
    progress: "Прогресс",
    puzzleSolved: "PUZZLE РЕШЁН!",
    puzzleInfo: "Bitcoin Puzzles - реальные адреса с известным диапазоном ключей. Найди ключ - забери награду!",
    puzzleSearchModeLabel: "Режим поиска",
    puzzleModeRandom: "Случайный",
    puzzleModeSequential: "Последовательный",
    puzzleStartFrom: "Начать с",
    puzzleThreads: "Потоков",
    puzzleIntensity: "Интенсивность",
    puzzleIntensityEco: "Эко",
    puzzleIntensityNormal: "Норма",
    puzzleIntensityTurbo: "Турбо",
    puzzleIntensityEcoHint: "Большие паузы между батчами (~15% CPU/ядро)",
    puzzleIntensityNormalHint: "Небольшие паузы (~50% CPU/ядро)",
    puzzleIntensityTurboHint: "Без пауз, на полную (~100% CPU/ядро)",
    puzzleSearchModeInfo: "Случайный — прыгает по случайным ключам диапазона (без прогресса, но может повезти раньше). Последовательный — идёт по порядку от точки старта (показывает прогресс, со временем полный охват).",
    puzzleIntensityInfo: "Эко — большие паузы, ~15% CPU на ядро. Норма — малые паузы, ~50%. Турбо — без пауз, на полную (~100% CPU на ядро).",
    puzzlePauseWhenHidden: "Снижать нагрузку, когда вкладка свёрнута",
    puzzleProgress: "Прогресс",
    puzzleDevice: "Устройство",
    puzzleDeviceCpu: "Процессор",
    puzzleDeviceGpu: "Видеокарта",
    puzzleDeviceInfo: "Процессор: считает на ядрах, число потоков выбираете сами. Видеокарта: считает в нативном движке OpenCL, который запускает локальный сервер, в тысячи раз быстрее (без движка включается запасной WebGPU в браузере). Перед каждым поиском на видеокарте идёт самопроверка: в диапазон подкладываются известные ключи, и карта обязана их найти.",
    puzzleGpuUnavailable: "Видеокарта недоступна: нативный движок не установлен, а в браузере нет WebGPU.",
    puzzleGpuSmallRange: "Диапазон слишком мал для видеокарты.",
    puzzleGpuStarting: "Запускаю видеокарту и самопроверку...",
    puzzleThreadsUnit: "потоков",
    puzzleSearchError: "Поиск остановлен: {error}",
    puzzleEtaFull: "Весь диапазон на этой скорости: {time}",
    unitSeconds: "сек",
    unitMinutes: "мин",
    unitHours: "ч",
    unitDays: "дн.",
    unitYears: "лет",
    unitThousandYears: "тыс. лет",
    unitMillionYears: "млн лет",
    unitBillionYears: "млрд лет",
    journalPerSec: "ключей/с",
    journalCoverage: "В прошлых запусках пройдено: {total} ключей ({percent}% диапазона). Повторно они не проверяются",
    puzzleCoveredTotal: "За все запуски пройдено: {total} ключей, {percent}% диапазона. Повторных проверок нет",
    journalStart: "Старт: {puzzle}, {device}, режим: {mode}",
    journalEngineCpu: "Процессор: {threads} потоков",
    journalEngineGpu: "Движок готов: {device} ({backend}), {threads} потоков GPU",
    journalSelftest: "Самопроверка пройдена: найдено {cases} из {cases} подложенных ключей за {seconds} с",
    journalPosition: "Ищу с отметки {percent}% диапазона (ключ {key})",
    journalSpeed: "Скорость: {speed}",
    journalSummary: "За {period}: {keys} ключей, средняя {speed}. Всего {total}",
    journalSpeedDrop: "Скорость упала до {speed} (было {base}). Возможно, устройство занято другой программой",
    journalSpeedBack: "Скорость восстановилась: {speed} (просадка длилась {period})",
    journalGpuHot: "Видеокарта горячая: {temp}°C",
    journalGpuCool: "Видеокарта остыла: {temp}°C",
    journalIntensity: "Интенсивность: {name}",
    journalStopped: "Остановлено: {total} ключей за {period}",
    journalRangeDone: "Диапазон пройден целиком: {total} ключей, ключа здесь нет",
    journalFound: "КЛЮЧ НАЙДЕН для {address}. Смотри окно с ключом",
    journalChipTime: "Время поиска",
    journalChipPosition: "Позиция в диапазоне",
    journalChipTemp: "Температура видеокарты",
    journalChipPower: "Потребление видеокарты",
    journalChipLoad: "Загрузка видеокарты",

    // Intro/About modal
    introWhatIsThis: "Что это такое?",
    introDescription: "BitKeys — инструмент для поиска Bitcoin-адресов с балансом в пространстве приватных ключей.",
    introHowItWorks: "Как это работает?",
    introManualMode: "Ручной режим:",
    introManualModeDesc: "Выберите страницу и просканируйте её",
    introAutoMode: "Авто режим:",
    introAutoModeDesc: "Автоматически сканирует случайные страницы",
    introPuzzleMode: "Puzzle режим:",
    introPuzzleModeDesc: "Поиск ключей к адресам Bitcoin Puzzle с реальными наградами",
    introWhatHappens: "Что происходит при находке?",
    introWhatHappensDesc: "Все найденные адреса с балансом или историей автоматически сохраняются в истории. Каждая страница содержит 128 адресов.",
    introSecurity: "Безопасность:",
    introSecurityDesc: "Приложение работает локально в вашем браузере. Приватные ключи не передаются на серверы.",
    introImportant: "Важно:",
    introImportantDesc: "Этот проект создан исключительно в образовательных целях. Ни в коем случае не тратьте биткоины, которые найдёте — они могут принадлежать кому-то другому (например, Сатоши Накамото)!",
    introStartBtn: "Понятно, начать!"
  }
};

// Функция для интерполяции строк с параметрами
export const interpolate = (text, params = {}) => {
  return text.replace(/\{(\w+)\}/g, (match, key) => {
    return params[key] !== undefined ? params[key] : match;
  });
};
