AG.asliLabs.push({
  id: 'invoice-missing',
  icon: '🧨',
  title: 'Invoice nahi bana',
  kindLabel: 'Asli Chaos · 2 round',
  minutes: 20,
  pitch: 'SNS → SQS fan-out mein chhupi galti dhoondho — queue policy aur filter policy',
  level: 'sqssns',
  xp: 100,
  story: 'ShopKaro mein har order ek SNS topic par jaata hai. Wahan se do queues ko copy milti hai: email queue aur invoice ' +
    'queue. Kal raat se customers ko email mil rahe hain, par ek bhi invoice nahi bana. Kahin config mein galti chhupi hai.',
  steps: [
    {
      kind: 'setup',
      text: 'ShopKaro ka account banega: topic shopkaro-order-events, aur do queues — shopkaro-email-q aur shopkaro-invoice-q. ' +
        'Dono SNS se subscribed hain. Ek galti bhi chhupi hogi.',
    },
    {
      kind: 'predict',
      text: 'Ek test order publish karo: aws sns publish --topic-arn $TOPIC --message \'{"type":"OrderPlaced","orderId":"2001"}\' — ' +
        'SNS ek MessageId lautata hai. Kya iska matlab hai ki invoice queue tak order pahunch gaya?',
      options: ['Haan — MessageId mila matlab har queue tak pahuncha', 'Nahi — MessageId sirf itna batata hai ki SNS ne message le liya',
        'Haan, agar email queue ko mila toh invoice ko bhi mila'],
      answer: 1,
      run: {
        cmd: 'aws sqs receive-message --queue-url $INVOICE_Q --wait-time-seconds 2',
        match: 'receive-message.*(\\$INVOICE_Q|/shopkaro-invoice-q)',
        publish: true,
        say: 'Publish karne ke baad invoice queue dekho:',
        expect: [{ want: ['empty'], miss: 'Invoice queue mein order dikha? Toh galti pehle hi theek ho gayi — "↺ Lab shuru se" dabao.' }],
      },
      why: 'Publish ka MessageId sirf yeh saabit karta hai ki topic ne message le liya. Har subscriber tak delivery alag kaam hai, ' +
        'aur woh chupchaap fail ho sakta hai. Isliye "publish safal" ko "delivery safal" mat samjho — queue mein dekho.',
    },
    {
      kind: 'task',
      text: 'Galti dhoondho aur theek karo. Email queue chal rahi hai, invoice queue nahi — dono ka farak dhoondho. ' +
        'Theek karne ke baad "Check karo" ek naya order bhejkar asli delivery jaanchega.',
      action: 'fixPolicy',
      hints: [
        'Message topic tak pahuncha. Ab queue mein likhne se kaun rok sakta hai — SNS, ya queue khud?',
        'Dono queues ki policy milao: aws sqs get-queue-attributes --queue-url $INVOICE_Q --attribute-names Policy',
        'Kal raat wali file lab folder mein hai: cat invoice-attrs.json — Resource kis queue ka ARN hai?',
        'edit invoice-attrs.json se Resource theek karo, phir: aws sqs set-queue-attributes --queue-url $INVOICE_Q --attributes file://invoice-attrs.json',
      ],
    },
    {
      kind: 'quiz',
      text: 'Kya toota tha?',
      options: ['SNS topic band tha', 'Invoice queue ki policy kisi aur queue (email) ke ARN ke liye thi — SNS ko invoice queue mein likhne ki ijaazat nahi thi',
        'Invoice subscription confirm nahi hui thi'],
      answer: 1,
      why: 'Queue policy sirf us Resource par lagti hai jo usme likha hai. Copy-paste mein ARN nahi badla, toh invoice queue ke liye ' +
        'koi Allow nahi tha. Is test mein invoice queue ko order nahi mila. Resource mein invoice queue ka ARN do. Topic wahi hai, isliye SourceArn bhi wahi rahega.',
    },
    {
      kind: 'setup',
      reset: false,
      action: 'round2',
      text: 'Round 2 — agle din. Marketing team invoice subscription par ek filter lagayegi: sirf OrderPlaced invoice mein jaaye, cancel nahi.',
      button: 'Agla din shuru karo',
    },
    {
      kind: 'predict',
      text: 'Filter hai {"type":["OrderPlaced"]}. Publisher message body mein {"type":"OrderPlaced", ...} bhejta hai. ' +
        'Naya OrderPlaced publish karo. Invoice queue ko milega?',
      options: ['Haan — dono jagah OrderPlaced likha hai', 'Nahi — filter default mein message attributes dekhta hai, body nahi',
        'Haan, par 1 minute der se'],
      answer: 1,
      run: {
        cmd: 'aws sqs receive-message --queue-url $INVOICE_Q --wait-time-seconds 2',
        match: 'receive-message.*(\\$INVOICE_Q|/shopkaro-invoice-q)',
        publish: true,
        say: 'Publish karo (upar jaisa command), phir invoice queue dekho:',
        expect: [{ want: ['empty'], miss: 'Order mil gaya? Toh filter pehle se theek hai — "↺ Lab shuru se" dabao.' }],
      },
      why: 'Filter policy ka scope default mein MessageAttributes hota hai. Publisher ne type body mein bheja, attribute mein ' +
        'nahi — toh filter ko "type" mila hi nahi aur message gira diya gaya.',
    },
    {
      kind: 'task',
      text: 'Filter mat hatao (cancel invoice mein nahi jaana chahiye). Use sahi jagah dekhna sikhao. "Check karo" ek OrderPlaced ' +
        'aur ek OrderCancelled bhejkar jaanchega.',
      action: 'fixFilter',
      hints: [
        'Subscription par filter kis jagah type dhoondh raha hai?',
        'aws sns get-subscription-attributes --subscription-arn $INVOICE_SUB se scope dekho.',
        'aws sns set-subscription-attributes --subscription-arn $INVOICE_SUB --attribute-name FilterPolicyScope --attribute-value MessageBody',
      ],
    },
    {
      kind: 'quiz',
      text: 'Agar publisher type ko message attribute mein bhejta (--message-attributes), toh kaunsa scope sahi hota?',
      options: ['MessageBody', 'MessageAttributes (default)', 'Dono mein se koi bhi — SNS khud dhoondh leta hai'],
      answer: 1,
      why: 'Filter wahi dekhta hai jo scope kehta hai. Attribute mein type ho toh default MessageAttributes; body mein ho toh ' +
        'MessageBody. AWS par filter badalne ka asar sab jagah pahunchne mein 15 minute tak lag sakte hain.',
    },
  ],
  takeaway: 'Publish safal ≠ delivery safal. Queue policy mein Resource se queue chuno. aws:SourceArn se SNS ki permission isi topic tak rakho. ' +
    'Filter policy ka scope (attributes ya body) publisher ke format se milao. Galti dhoondhne ka tareeka: jo chal raha hai ' +
    'aur jo nahi chal raha, dono ki config milao.',
});
