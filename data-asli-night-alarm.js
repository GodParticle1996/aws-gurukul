AG.asliLabs.push({
  id: 'night-alarm',
  icon: '🔔',
  title: 'Raat 2 baje kaun jagayega?',
  kindLabel: 'Pehle socho + Theek karo',
  minutes: 15,
  pitch: 'DLQ par alarm laga hai, phir bhi chup — galat metric pakdo aur asli pager bajao',
  level: 'observability',
  xp: 110,
  story: 'ShopKaro ke payment orders shopkaro-pay-q se aate hain. Jo order baar-baar fail ho, SQS use DLQ (dead-letter queue — ' +
    'fail hue messages ki alag queue, shopkaro-pay-dlq) ' +
    'mein daal deta hai. Teammate ne DLQ par CloudWatch alarm lagaya, jo SNS topic se on-call ka pager bajata hai. Par kal raat ' +
    '40 orders DLQ mein pade rahe, aur kisi ko pata nahi chala.',
  steps: [
    {
      kind: 'setup',
      text: 'Payment queue, DLQ, on-call SNS topic, pager queue (asli pager ki jagah) aur teammate ka alarm banega.',
    },
    {
      kind: 'traffic',
      text: 'Bridge 3 zehreele orders bhejega. Consumer har baar fail hoga, aur SQS unhe DLQ mein daal dega. Teammate ka alarm ' +
        'DLQ ke NumberOfMessagesSent par hai (Sum > 0). Kya pager bajega? (Bridge ~2 minute alarm dekhega.)',
      options: ['Haan — DLQ mein message aaya matlab "sent" hua, 1–2 minute mein bajega',
        'Nahi — SQS ne khud DLQ mein daala (redrive); woh NumberOfMessagesSent mein nahi ginta',
        'Nahi — DLQ ke alarm 15 minute baad hi bajte hain'],
      answer: 1,
      why: 'NumberOfMessagesSent sirf un messages ko ginta hai jo kisi ne SendMessage se bheje. Fail hone par SQS jo message ' +
        'khud DLQ mein le jaata hai, woh is metric mein nahi aata. Isliye yeh alarm hamesha chup rahega. DLQ mein kitne pade hain — ' +
        'yeh ApproximateNumberOfMessagesVisible batata hai.',
      action: 'poison',
      button: 'Zehreele orders bhejo',
    },
    {
      kind: 'task',
      text: 'Alarm pay-dlq-alarm theek karo (wahi naam, put-metric-alarm purane ko badal deta hai): DLQ mein ek bhi message ho toh ' +
        '1 minute mein baje, aur $TOPIC ko bheje. "Check karo" config dekhega, phir asli alarm bajne aur pager par message ' +
        'aane ka intezaar karega (1–2 minute).',
      action: 'checkAlarm',
      hints: [
        'Kaunsi metric batati hai ki queue mein abhi kitne messages pade hain?',
        'Metric ApproximateNumberOfMessagesVisible, dimension QueueName = $DLQ_NAME (DLQ ka naam, URL nahi), statistic Maximum, ' +
          'period 60, evaluation-periods 1, threshold 0, GreaterThanThreshold.',
        'aws cloudwatch put-metric-alarm --alarm-name $ALARM --namespace AWS/SQS --metric-name ApproximateNumberOfMessagesVisible ' +
          '--dimensions Name=QueueName,Value=$DLQ_NAME --statistic Maximum --period 60 --evaluation-periods 1 --threshold 0 ' +
          '--comparison-operator GreaterThanThreshold --alarm-actions $TOPIC',
      ],
    },
    {
      kind: 'quiz',
      text: 'Ek raat kisi ne payment Lambda ka trigger (event source mapping) disable kar diya — koi order fail nahi hua, bas koi ' +
        'queue se receive hi nahi kar raha. Kya DLQ wala alarm bajega?',
      options: ['Haan — order ruke toh DLQ mein jaayenge',
        'Nahi — koi receive hi nahi kar raha, toh message DLQ tak nahi jaate. Source queue ka ApproximateAgeOfOldestMessage dekho',
        'Haan — Lambda band hone par SQS sab DLQ mein bhej deta hai'],
      answer: 1,
      why: 'DLQ tak message tabhi jaata hai jab use maxReceiveCount baar receive kiya gaya ho. Koi consumer hi na ho toh message ' +
        'source queue mein pade rehte hain aur unki umar badhti jaati hai. Isliye do alarm chahiye: DLQ depth (orders fail ho rahe) ' +
        'aur source queue ka ApproximateAgeOfOldestMessage (orders atke hue hain).',
    },
  ],
  takeaway: 'Alarm banana kaafi nahi — use sach mein bajta hua dekho. DLQ ke liye ApproximateNumberOfMessagesVisible > 0 lagao; ' +
    'NumberOfMessagesSent redrive wale messages nahi ginta. Atke orders ke liye source queue ka ApproximateAgeOfOldestMessage.',
});
