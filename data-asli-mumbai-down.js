AG.asliLabs.push({
  id: 'mumbai-down',
  icon: '🌍',
  title: 'Mumbai down',
  kindLabel: 'Region drill',
  minutes: 15,
  pitch: 'Do local emulators, ek band — backup se Singapore chalu karo aur RPO/RTO khud gino',
  level: 'dr',
  xp: 100,
  story: 'ShopKaro ka orders data Mumbai (ap-south-1) mein hai. DR plan: har ghante backup, aur Singapore (ap-southeast-1) ' +
    'mein backup restore karne ke liye khaali table pehle se taiyaar hai. Is lab mein do alag emulators do regions hain — aur ek ko sach mein band kiya jaayega.',
  steps: [
    {
      kind: 'setup',
      text: 'Do regions chalu honge: Mumbai (50 orders) aur Singapore (khaali table). Aakhri backup 09:00 ka hai, lab folder mein.',
    },
    {
      kind: 'predict',
      text: 'Abhi 09:40 hai. Mumbai mein orders gino. Aakhri backup 09:00 ka hai aur usme 40 orders hain. Agar abhi Mumbai ' +
        'gaya aur hum backup se Singapore chalu karein, toh kitne orders kho jaayenge?',
      options: ['0 — backup hai na', '10 — jo 09:00 ke baad aaye', '50 — sab'],
      answer: 1,
      run: {
        cmd: 'aws dynamodb scan --table-name shopkaro-orders --select COUNT',
        match: 'dynamodb scan.*shopkaro-orders(?!.*(ap-southeast-1|\\$SIN))',
        say: 'Mumbai (default region) mein gino:',
        expect: [{ want: ['count:50'], miss: 'Count 50 nahi aaya — kya --region badal diya? Default (Mumbai) par chalao.' }],
      },
      why: '09:00 ke backup mein 40 orders hain. 09:40 tak aaye agle 10 orders sirf Mumbai mein hain.',
    },
    {
      kind: 'setup',
      reset: false,
      action: 'outage',
      text: 'Ghadi aage badhao. 09:41 par kuch hone wala hai.',
      button: 'Ghadi aage badhao (09:41)',
    },
    {
      kind: 'predict',
      text: 'Wahi command dobara chalao (Mumbai). Kya hoga?',
      options: ['50 — data Mumbai mein safe hai, dikhega', 'Error — endpoint se connect hi nahi hoga', '0 — table khaali ho gayi'],
      answer: 1,
      run: {
        cmd: 'aws dynamodb scan --table-name shopkaro-orders --select COUNT',
        match: 'dynamodb scan.*shopkaro-orders(?!.*(ap-southeast-1|\\$SIN))',
        expect: [{ want: ['err:Could not connect'], miss: 'Command chal gaya? Kya --region Singapore tha? Default (Mumbai) par chalao.' }],
      },
      why: 'Is drill mein Mumbai ka emulator band hai. Data shayad wahan safe ho, par tum tak nahi pahunch sakta — ' +
        'Singapore ki table dekhne ke liye --region $SIN do.',
    },
    {
      kind: 'task',
      text: 'Singapore chalu karo: backup files Singapore ki table mein daalo. Har command mein --region $SIN lagao. ' +
        'batch-write-item ek baar mein 25 items tak leta hai — isliye backup do files mein hai.',
      action: 'checkRestore',
      hints: [
        'ls mein 09:00 ke backup ki kaunsi files dikh rahi hain?',
        'aws dynamodb batch-write-item --request-items file://backup-0900-part1.json --region $SIN',
        'part2 bhi daalo, phir gino: aws dynamodb scan --table-name shopkaro-orders --select COUNT --region $SIN',
      ],
    },
    {
      kind: 'quiz',
      text: 'ShopKaro ne outage se pehle tay kiya ki service 15 minute ke andar wapas chalni chahiye. Is limit ka naam kya hai?',
      options: ['RPO — kitna purana data chalega', 'RTO — service wapas laane ki time limit', 'SLA — service ka samjhauta'],
      answer: 1,
      why: 'RTO downtime ki limit hai. RPO batata hai kitne waqt ka data khona chalega. 09:00 se 09:41 tak ka gap 41 minute tha. ' +
        '10 orders kho gaye. Is drill mein humne table restore ki. Customers ki service kab chali, woh alag se naapna hoga.',
    },
    {
      kind: 'quiz',
      text: 'Business kehta hai: kuch second ka data loss chalega, service kuch minute mein wapas chahiye. Kya chunoge?',
      options: ['Har ghante backup Singapore copy karo (abhi wala plan)',
        'DynamoDB global table — Singapore mein live replica, async replication (aam taur par 1 second ke andar)',
        'Mumbai mein hi Multi-AZ — 3 AZ kaafi hain'],
      answer: 1,
      why: 'Multi-AZ region ke andar bachata hai, poore region ke jaane se nahi. Ghante wala backup = RPO ghante tak. Global ' +
        'table mein async copy aam taur par jaldi pahunchti hai, par der badh sakti hai. Service ke liye traffic bhi modna hoga. Zero data ' +
        'loss ka target ho toh supported regions mein MRSC dekho. Doosre region ke jawab ka intezaar writes ka waqt badha sakta hai.',
    },
  ],
  takeaway: 'RPO batata hai kitne waqt ka data khona chalega. RTO batata hai service kitni der band reh sakti hai. ' +
    'Backup restore ke baad data aur service dono jaancho. Global table ke saath bhi traffic modne ki practice karo.',
});
