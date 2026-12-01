AG.asliLabs.push({
  id: 'mumbai-down',
  icon: '🌍',
  title: 'Mumbai down',
  kindLabel: 'Region drill',
  minutes: 15,
  pitch: 'Do asli regions, ek band — backup se Singapore chalu karo aur RPO/RTO khud gino',
  level: 'dr',
  xp: 100,
  story: 'ShopKaro ka orders data Mumbai (ap-south-1) mein hai. DR plan: har ghante backup, aur Singapore (ap-southeast-1) ' +
    'mein khaali table pehle se taiyaar (pilot light). Is lab mein do alag emulators do regions hain — aur ek ko sach mein band kiya jaayega.',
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
        expect: [{ want: ['has:"Count": 50'], miss: 'Count 50 nahi aaya — kya --region badal diya? Default (Mumbai) par chalao.' }],
      },
      why: 'Backup ke baad jo aaya, woh sirf Mumbai mein tha. Backup se restore = 09:00 tak ka data. Is "kitna data jaa sakta ' +
        'hai" ko RPO kehte hain — yahan ~40 minute, yaani 10 orders.',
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
      why: 'Region outage mein API endpoint hi jawab nahi deta. Data shayad wahan safe ho, par tum tak nahi pahunch sakta — ' +
        'isliye DR plan hamesha doosre region mein hota hai, aur us region ke commands mein --region alag dena padta hai.',
    },
    {
      kind: 'task',
      text: 'Singapore chalu karo: backup files Singapore ki table mein daalo. Har command mein --region $SIN lagao. ' +
        'batch-write-item ek baar mein 25 items tak leta hai — isliye backup do files mein hai.',
      action: 'checkRestore',
      hints: [
        'Lab folder ki files dekho: ls',
        'aws dynamodb batch-write-item --request-items file://backup-0900-part1.json --region $SIN',
        'part2 bhi daalo, phir gino: aws dynamodb scan --table-name shopkaro-orders --select COUNT --region $SIN',
      ],
    },
    {
      kind: 'quiz',
      text: 'Mumbai gaya 09:41 par, aur Singapore restore poora hua jab tumne dono files daal di. ShopKaro jitni der band ' +
        'raha, use kya kehte hain?',
      options: ['RPO — kitna data gaya', 'RTO — wapas chalu hone mein kitna time laga', 'SLA — AWS ka vaada'],
      answer: 1,
      why: 'RTO = band rehne ka time (yahan: tumhare restore commands jitna). RPO = kitna data gaya (yahan: 10 orders, ~40 minute). ' +
        'Dono alag cheezein hain, aur DR design dono ke liye alag faisle leta hai.',
    },
    {
      kind: 'quiz',
      text: 'Business kehta hai: order khona bilkul nahi chalega — RPO kuch second, RTO kuch minute. Kya chunoge?',
      options: ['Har ghante backup Singapore copy karo (abhi wala plan)',
        'DynamoDB global table — Singapore mein live replica, async replication (aam taur par 1 second ke andar)',
        'Mumbai mein hi Multi-AZ — 3 AZ kaafi hain'],
      answer: 1,
      why: 'Multi-AZ region ke andar bachata hai, poore region ke jaane se nahi. Ghante wala backup = RPO ghante tak. Global ' +
        'table ka replica pehle se live hai, toh RPO second ke aas-paas aur RTO bas traffic modne jitna. Bilkul zero data ' +
        'loss chahiye toh multi-Region strong consistency (MRSC) — par har write ki latency badhti hai.',
    },
  ],
  takeaway: 'Region outage = endpoint gayab, data tak pahunch nahi. RPO = kitna data gaya (backup kitna purana), RTO = kitni ' +
    'der band. Pilot light mein data restore karna padta hai; global table mein replica pehle se live hota hai. ' +
    'DR ka plan aur commands (--region) pehle se likh kar practice karo.',
});
