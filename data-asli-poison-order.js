AG.asliLabs.push({
  id: 'poison-order',
  icon: '🔮',
  title: 'Zehreela order',
  kindLabel: 'Pehle socho, phir chalao',
  minutes: 15,
  pitch: 'SQS visibility timeout, retry aur DLQ — asli queue par',
  level: 'int-9-sqssns',
  xp: 80,
  story: 'ShopKaro ka order #1042 galat pincode ke saath aaya. Har baar consumer use uthata hai aur crash ho jaata hai. ' +
    'Order kahin gaya nahi, par aage bhi nahi badh raha. Har step par pehle andaaza lagao, phir asli queue se poochho.',
  steps: [
    {
      kind: 'setup',
      text: 'Do queues banengi: shopkaro-orders (visibility timeout 15 s, 3 try ke baad DLQ) aur shopkaro-orders-dlq. ' +
        'Phir order #1042 queue mein jaayega.',
    },
    {
      kind: 'predict',
      text: 'Consumer ne order #1042 receive kiya aur crash ho gaya — delete nahi kiya. Tum turant (15 second ke andar) ' +
        'dobara receive karte ho. Kya milega?',
      options: ['Wahi order #1042 dobara', 'Kuch nahi — khaali jawab', 'Error: "message locked hai"'],
      answer: 1,
      run: { cmd: 'aws sqs receive-message --queue-url $ORDERS', match: 'receive-message.*(\\$ORDERS|/shopkaro-orders)( |$)', times: 2,
        say: 'Ab yeh command jaldi-jaldi 2 baar chalao:' },
      why: 'Receive karte hi message 15 second (visibility timeout) ke liye chhup jaata hai. Woh queue mein hai, par kisi aur ko ' +
        'nahi dikhta. Delete nahi hua toh timeout ke baad wapas aayega. Doosri baar bhi order dikha? Matlab 15 second beet gaye the.',
    },
    {
      kind: 'predict',
      text: '15 second ruko. Phir receive karo, is baar ApproximateReceiveCount bhi maango. Kya dikhega?',
      options: ['Wahi message (wahi MessageId), ApproximateReceiveCount = 2', 'Naya MessageId wala copy, count = 1',
        'Kuch nahi — SQS ne crash wala message hata diya'],
      answer: 0,
      run: { cmd: 'aws sqs receive-message --queue-url $ORDERS --attribute-names ApproximateReceiveCount',
        match: 'receive-message.*(\\$ORDERS|/shopkaro-orders)( |$).*ApproximateReceiveCount', needOutput: true,
        emptyHint: 'Khaali aaya — message abhi bhi chhupa hai. Thoda aur ruko aur dobara chalao.' },
      why: 'Wahi message lautta hai, MessageId nahi badalta. Har receive par ApproximateReceiveCount badhta hai — ' +
        'isi number se SQS jaanta hai ki message kitni baar fail hua.',
    },
    {
      kind: 'predict',
      text: 'Is queue par maxReceiveCount = 3 hai. Consumer har baar crash hota hai. 3rd receive ke baad agla receive ' +
        'karne par order #1042 ka kya hoga?',
      options: ['4th baar bhi aayega — SQS hamesha retry karta hai', 'DLQ (shopkaro-orders-dlq) mein chala jaayega; main queue khaali',
        'Hamesha ke liye delete ho jaayega'],
      answer: 1,
      run: { cmd: 'aws sqs receive-message --queue-url $DLQ', match: 'receive-message.*(\\$DLQ|/shopkaro-orders-dlq)', needOutput: true,
        say: 'Main queue se 15-15 second ke gap par receive karte raho jab tak khaali na aaye. Phir DLQ dekho:',
        emptyHint: 'DLQ abhi khaali hai. Main queue se 15 second ke gap par aur receive karo (count 3 ke paar jaana chahiye), phir DLQ dekho.' },
      why: 'Count maxReceiveCount (3) ke paar gaya, toh SQS ne message DLQ mein daal diya. Ab woh baaki orders ko nahi rokta, ' +
        'aur insaan use aaraam se jaanch sakta hai.',
    },
    {
      kind: 'task',
      text: 'Asli bug: payment consumer ek order par 40 second tak kaam karta hai, par visibility timeout 15 second hai. ' +
        '15 second baad doosra worker wahi order utha leta hai — double charge! shopkaro-orders ka visibility timeout ' +
        'kam se kam 60 second karo. DLQ wali setting mat todna.',
      action: 'fixVisibility',
      hints: ['Kaunsi queue setting message ko chhupa ke rakhti hai?', 'aws sqs set-queue-attributes --queue-url $ORDERS --attributes ...',
        'aws sqs set-queue-attributes --queue-url $ORDERS --attributes VisibilityTimeout=60'],
    },
    {
      kind: 'task',
      text: 'DLQ mein order jaanchne ke liye time chahiye. Default retention 4 din hai. shopkaro-orders-dlq ka ' +
        'MessageRetentionPeriod sabse zyada (14 din = 1209600 second) karo.',
      action: 'fixRetention',
      hints: ['Message kitne din queue mein rehta hai — us setting ka naam kya hai?',
        'aws sqs set-queue-attributes --queue-url $DLQ --attributes MessageRetentionPeriod=1209600'],
    },
    {
      kind: 'quiz',
      text: 'Order #1042 ko bheje 3 din ho gaye, tab woh DLQ mein gaya. Dono standard queues ki retention 4 din hai. Order kab mitega?',
      options: ['DLQ mein aane ke 4 din baad', 'Pehli baar bheje jaane ke 4 din baad — yaani DLQ mein sirf ~1 din bachega',
        'Kabhi nahi — DLQ mein message expire nahi hote'],
      answer: 1,
      why: 'Standard queue mein expiry message ke pehle enqueue time se ginti hai — DLQ mein jaane par ghadi reset nahi hoti. ' +
        'Isliye DLQ ki retention hamesha source queue se lambi rakho.',
    },
  ],
  takeaway: 'Receive = chhupna, delete = khatam. Visibility timeout consumer ke sabse lambe kaam se zyada rakho. ' +
    'maxReceiveCount ke baad message DLQ mein jaata hai, aur DLQ ki retention source se lambi rakho.',
});
