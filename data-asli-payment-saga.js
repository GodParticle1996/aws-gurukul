AG.asliLabs.push({
  id: 'payment-saga',
  icon: '🧾',
  title: 'Payment saga',
  kindLabel: 'Banao aur Todo',
  minutes: 25,
  pitch: 'Step Functions mein Retry aur Catch khud likho — kaunsi galti dobara try karein, kahan stock wapas karein',
  level: 'events',
  xp: 130,
  story: 'Saga = kai steps ka kaam, jahan beech mein fail hone par pichhle steps ka ulta kaam (jaise stock wapas) chalta hai. ' +
    'ShopKaro ka checkout ek Step Functions state machine hai: ReserveStock (stock rok lo) → ChargePayment (paisa kaato) → ' +
    'Ship. Payment gateway kabhi-kabhi timeout deta hai, aur kabhi bank card decline karta hai. Abhi machine mein na Retry hai, ' +
    'na Catch. Warehouse wale shikayat kar rahe hain: "stock reserved dikhta hai, par order hai hi nahi!"',
  steps: [
    {
      kind: 'setup',
      text: 'Teen Lambda functions (reserve, charge, release), do tables, roles aur state machine shopkaro-saga (v1) banenge. ' +
        'Orders mein gatewayTimeouts lab ka knob hai: gateway pehli itni koshishon mein jawab nahi deta.',
    },
    {
      kind: 'traffic',
      text: 'v1 par do orders: ek mein gateway 1 baar timeout dega, doosre mein bank card decline karega. Dono ka kya hoga?',
      options: ['Step Functions khud retry karega — dono theek', 'Dono FAILED, aur dono ka stock reserved hi atka rahega',
        'Timeout wala retry se chal jaayega, sirf declined fail hoga'],
      answer: 1,
      why: 'Task state par Retry na likho toh Step Functions galti par poora execution fail kar deta hai. Aur jo kaam pehle ho ' +
        'chuka (stock reserve) usko wapas karne wala bhi koi nahi — use compensation kehte hain, aur woh tumhe khud likhna padta hai.',
      action: 'tryV1',
      button: 'Do orders chalao',
    },
    {
      kind: 'task',
      text: 'Banao: saga.asl.json kholo (edit saga.asl.json). ChargePayment ke do TODO bharo. (1) Retry: sirf GatewayTimeout par, ' +
        '3 baar tak, 1 s gap se shuru, har baar gap double. Card decline par retry nahi. (2) Catch: retry ke baad bhi fail ho — ' +
        'koi bhi galti — toh ReleaseStock. Phir machine update karo. "Check karo" teen asli orders chalayega.',
      action: 'checkSaga',
      hints: [
        'Card declined ko dobara try karne se kya badlega? Aur gateway timeout ko?',
        'Retry ek list hai: [{"ErrorEquals": ["GatewayTimeout"], "IntervalSeconds": 1, "MaxAttempts": 3, "BackoffRate": 2}]',
        'Catch bhi list hai: [{"ErrorEquals": ["States.ALL"], "ResultPath": "$.error", "Next": "ReleaseStock"}] — ResultPath ' +
          'se error input ke andar judta hai, orderId bacha rehta hai.',
        'aws stepfunctions update-state-machine --state-machine-arn $SAGA --definition file://saga.asl.json',
      ],
    },
    {
      kind: 'traffic',
      text: 'Ab asli load: 12 orders — 7 normal, 3 flaky gateway, 1 declined card, 1 jab gateway poora down. Scorecard hara hona chahiye.',
      action: 'load',
      button: 'Traffic bhejo',
      hints: ['Laal aaya? Retry kis error par hai, aur Catch ka ResultPath kya hai?'],
    },
    {
      kind: 'traffic',
      text: 'Todo: kisi ne JSON "saaf" karte hue Catch se "ResultPath": "$.error" hata diya. 3 fail hone wale orders aayenge. ' +
        'Stock ka kya hoga?',
      options: ['Kuch nahi — Catch ka error alag jagah rehta hai',
        'ReleaseStock ko orderId nahi milega — release khud fail, stock atka',
        'Step Functions khud orderId wapas jod deta hai'],
      answer: 1,
      why: 'ResultPath na ho toh Catch poore input ko error se badal deta hai: agle state ko sirf {"Error", "Cause"} milta hai. ' +
        'ReleaseStock ne event["orderId"] padha — KeyError — aur compensation khud fail ho gaya. ResultPath "$.error" input ' +
        'rakhta hai aur error usme jodta hai. (Bridge ne test ke baad tumhara design wapas laga diya.)',
      action: 'breakResultPath',
      button: 'Naya traffic bhejo',
    },
    {
      kind: 'quiz',
      text: 'ChargePayment par Retry (GatewayTimeout) aur Catch (States.ALL) dono hain. Gateway timeout aaya. Pehle kya hoga?',
      options: ['Catch turant chalega — States.ALL sab pakadta hai', 'Pehle Retry ki saari koshishein; tab bhi fail toh Catch',
        'Retry aur Catch dono saath chalenge'],
      answer: 1,
      why: 'Galti aane par Step Functions pehle Retry dekhta hai. Retry ki koshishein khatam hone par hi Catch chalta hai. ' +
        'Isliye gateway down wala order 4 baar try hua, phir stock wapas hua.',
    },
  ],
  takeaway: 'Retry sirf un galtiyon par jo dobara try karne se theek ho sakti hain (timeout); card decline jaisi galti par nahi. ' +
    'Har ho chuke kaam ka ulta kaam (compensation) Catch se chalao. Catch mein ResultPath "$.error" rakho, warna agla state ' +
    'input kho deta hai. Retry pehle, Catch baad mein. Asli payment par charge dobara bhejte waqt idempotency key do (ek hi ' +
    'order ka charge do baar na kate). Asli AWS mein task arn:aws:states:::lambda:invoke se likhte hain; yeh lab seedha ' +
    'Lambda ARN use karti hai, taaki design saaf dikhe.',
});
