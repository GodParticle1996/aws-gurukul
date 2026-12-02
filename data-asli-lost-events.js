AG.asliLabs.push({
  id: 'lost-events',
  icon: '🔁',
  title: 'Order event kho gaya',
  kindLabel: 'Asli Chaos + Replay',
  minutes: 20,
  pitch: 'EventBridge rule chupchaap events chhod raha hai — galti pakdo, phir archive se sirf khoye orders wapas lao',
  level: 'events',
  xp: 110,
  story: 'ShopKaro ka order service har order par custom bus shopkaro-bus par event daalta hai. Do rules hain: email-rule ' +
    '(har order → email queue) aur invoice-rule (sirf OrderPlaced → invoice queue). Bus par ek archive bhi hai jo har event ' +
    'rakhta hai. Kal shaam order service ka naya version deploy hua. Aaj subah accounts team: "deploy ke baad ek bhi invoice nahi bana!"',
  steps: [
    {
      kind: 'setup',
      text: 'Bus, archive, do rules aur do queues banenge. Phir kal ki kahani chalegi: 2 orders deploy se pehle, 5 orders deploy ke baad.',
    },
    {
      kind: 'predict',
      text: 'cat last-event.json — yeh naye version ka ek event hai. cat invoice-pattern.json — yeh invoice-rule ka pattern hai. ' +
        'aws events test-event-pattern batata hai ki event pattern se match karta hai ya nahi. Kya jawab aayega?',
      options: ['true — source wahi hai, kaafi hai', 'false — detail-type alag hai, ek space bhi farak daalta hai',
        'Error — custom bus ke event test nahi hote'],
      answer: 1,
      run: {
        cmd: 'aws events test-event-pattern --event-pattern file://invoice-pattern.json --event file://last-event.json',
        match: 'events test-event-pattern.*invoice-pattern\\.json',
        say: 'Pattern aur event milao:',
        expect: [{ want: ['has:false'], miss: 'true aaya? Kya invoice-pattern.json pehle hi badal di? "↺ Lab shuru se" dabao.' }],
      },
      why: 'Naye version ne detail-type "OrderPlaced" se "Order Placed" kar diya. EventBridge pattern ki value exact milti hai — ' +
        'capital letters aur space bhi. Match nahi hua toh rule chalta hi nahi. Event bus par aaya, archive mein gaya, par invoice ' +
        'queue tak nahi. Koi error nahi, put-events ne bhi FailedEntryCount 0 lautaya.',
    },
    {
      kind: 'task',
      text: 'invoice-rule theek karo. Rollout aadha hua hai — kuch servers abhi bhi purana naam bhejte hain. Isliye dono naam ' +
        'pakdo: "OrderPlaced" aur "Order Placed". Source abhi bhi sirf shopkaro.orders rahe, aur cancel invoice mein na jaaye. ' +
        '"Check karo" chaar test events bhejega.',
      action: 'fixRule',
      hints: [
        'Pattern mein ek field ki value list hoti hai. List mein do naam ho sakte hain?',
        'edit invoice-pattern.json — "detail-type": ["OrderPlaced", "Order Placed"]. Phir test-event-pattern se dobara jaancho.',
        'aws events put-rule --name invoice-rule --event-bus-name $BUS --event-pattern file://invoice-pattern.json',
      ],
    },
    {
      kind: 'predict',
      text: 'Rule ab theek hai. Kal raat ke 5 orders (O-103 … O-107) ka kya? Invoice queue dekho.',
      options: ['Aa gaye — rule theek hote hi purane events bhi chal jaate hain',
        'Nahi aaye — rule sirf naye events par chalta hai; purane events ke liye archive se replay chahiye',
        'Aa jaayenge — EventBridge 24 ghante tak khud retry karta hai'],
      answer: 1,
      run: {
        cmd: 'aws sqs receive-message --queue-url $INVOICE_Q --wait-time-seconds 2',
        match: 'receive-message.*(\\$INVOICE_Q|/shopkaro-invoice-q)',
        expect: [{ want: ['empty'], miss: 'Queue mein kuch mila? Kya replay pehle hi chala diya? "↺ Lab shuru se" dabao.' }],
      },
      why: 'Rule event aate waqt hi match hota hai. Jo event kisi rule se match nahi hua, uska koi retry nahi hota — woh ' +
        'gaya. EventBridge ka retry sirf tab hota hai jab rule match hua par target tak pahunchna fail hua. Bachav: archive. ' +
        'Archive mein bus ke saare events hain, aur unhe dobara bus par bheja (replay) ja sakta hai.',
    },
    {
      kind: 'task',
      text: 'Archive se replay karo: sirf deploy ke baad wale events ($FROM se $TO), aur sirf invoice-rule ko. Pehle andaaza lagao — ' +
        'agar replay bina rule chune chalaya, toh email queue ka kya hoga?',
      options: ['Kuch nahi — replay sirf toote rule ko jaata hai', 'Email rule bhi dobara chalega — 5 customers ko email dobara',
        'Email rule replay events ko apne aap chhod deta hai'],
      answer: 1,
      why: 'Replay events ko bus par wapas bhejta hai, aur bus ki saari matching rules unhe dobara pakadti hain. Destination mein ' +
        'FilterArns se rules chuno. Har replayed event mein "replay-name" field hota hai, aur consumer phir bhi orderId se ' +
        'idempotent hona chahiye (wahi order do baar aaye toh bhi invoice ek hi bane).',
      action: 'checkReplay',
      hints: [
        'Replay ko kaise bataoge ki sirf ek rule ko bhejna hai?',
        'start-replay mein --event-source-arn $ARCHIVE_ARN, --event-start-time $FROM, --event-end-time $TO, aur ' +
          '--destination Arn=$BUS_ARN,FilterArns=$INVOICE_RULE_ARN',
        'aws events start-replay --replay-name invoice-fix-1 --event-source-arn $ARCHIVE_ARN --event-start-time $FROM ' +
          '--event-end-time $TO --destination Arn=$BUS_ARN,FilterArns=$INVOICE_RULE_ARN   (dobara try ho toh naam badlo: invoice-fix-2)',
      ],
    },
    {
      kind: 'quiz',
      text: 'Agli baar yeh galti jaldi kaise pakdein? Do alag galtiyaan: (1) pattern match nahi hua, (2) match hua par queue ' +
        'policy ne SendMessage rok diya. Kaunsi metrics batayengi?',
      options: ['Dono mein put-events ka FailedEntryCount badhega',
        '(1) invoice-rule ki Invocations badhna band ho jaayegi; (2) invoice-rule ki FailedInvocations badhegi',
        'Dono mein SQS ka NumberOfMessagesSent badhega'],
      answer: 1,
      why: 'FailedEntryCount sirf batata hai ki bus ne event liya ya nahi. Rule ke apne metrics (namespace AWS/Events, dimension ' +
        'RuleName) asli haal batate hain: match nahi hua → Invocations badhna band; target tak nahi pahuncha → FailedInvocations. ' +
        'FailedInvocations > 0 par alarm lagao, aur target par DLQ lagao taaki fail hue events bachein.',
    },
  ],
  takeaway: 'EventBridge pattern exact match hai — ek space ya capital letter bhi event chhudwa deta hai, aur koi error nahi aata. ' +
    'Rule theek karne se purane events wapas nahi aate; archive + replay se aate hain. Replay mein FilterArns se sirf zaroori rule ' +
    'chuno aur time window chhota rakho, warna doosre consumers dobara chalenge. Rule ke Invocations/FailedInvocations par nazar rakho.',
});
