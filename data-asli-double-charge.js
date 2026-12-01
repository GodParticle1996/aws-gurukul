AG.asliLabs.push({
  id: 'double-charge',
  icon: '🏗️',
  title: 'Double charge',
  kindLabel: 'Banao aur Todo',
  minutes: 30,
  pitch: 'Khud SQS → Lambda → DynamoDB payment pipeline banao, phir 40 orders ka load bhejo',
  level: 'sqssns',
  xp: 140,
  story: 'ShopKaro ka payment function (shopkaro-pay) taiyaar hai: har order ko DynamoDB mein likhta hai aur lab ke ledger mein ' +
    'charge likhta hai. Baaki pipeline tum banaoge. Phir bridge 40 orders bhejega — 30 achhe, 6 dobara aaye (retry), aur ' +
    '4 zehreele. Scorecard batayega: kisi ka do baar paisa kata? Koi order kho gaya?',
  steps: [
    {
      kind: 'setup',
      text: 'Function shopkaro-pay (Python, timeout 2 s), uska role shopkaro-pay-role (abhi sirf ledger likh sakta hai), aur ' +
        'ledger table banenge. Lab folder mein handler.py aur do JSON templates bhi milenge.',
    },
    {
      kind: 'task',
      text: 'Banao 1/4 — payments table. handler.py padho (cat handler.py): woh kis key par conditional put karta hai? ' +
        'Usi key wali table shopkaro-payments banao (on-demand billing).',
      action: 'checkTable',
      hints: [
        'handler.py mein ConditionExpression dhoondho — attribute_not_exists(…) mein kaunsa naam hai?',
        'aws dynamodb create-table --table-name shopkaro-payments --attribute-definitions … --key-schema … --billing-mode PAY_PER_REQUEST',
        'aws dynamodb create-table --table-name shopkaro-payments --attribute-definitions AttributeName=orderId,AttributeType=S ' +
          '--key-schema AttributeName=orderId,KeyType=HASH --billing-mode PAY_PER_REQUEST',
      ],
    },
    {
      kind: 'task',
      text: 'Banao 2/4 — queues. Pehle DLQ shopkaro-pay-dlq banao. Phir shopkaro-pay-q banao: visibility timeout function ' +
        'timeout ka kam se kam 6 guna (is lab mein 30 s se zyada nahi, taaki test jaldi chale), aur 5 delivery ke baad DLQ. ' +
        'Template: queue-attrs.json (edit queue-attrs.json).',
      action: 'checkQueues',
      hints: [
        'Source queue ko kaise pata chalega ki fail hua order kis DLQ mein bhejna hai?',
        'Function timeout 2 s → 6 × 2 = 12 s se kam nahi. Lambda ke saath AWS maxReceiveCount kam se kam 5 kehta hai.',
        'edit queue-attrs.json mein TODO bharo, phir: aws sqs create-queue --queue-name shopkaro-pay-q --attributes file://queue-attrs.json',
      ],
    },
    {
      kind: 'task',
      text: 'Banao 3/4 — permission. Role ko sirf utna do jitna chahiye: payments table par PutItem, aur queue se messages ' +
        'padhne/mitane ke liye ReceiveMessage, DeleteMessage, GetQueueAttributes. Template pay-policy.json mein seedhe Allow statements bharo. Resource "*" nahi.',
      action: 'checkRole',
      hints: [
        'Payments table aur queue ke liye kaunse alag ARN chahiye?',
        'edit pay-policy.json — har TODO mein action ka naam ya ARN.',
        'aws iam put-role-policy --role-name shopkaro-pay-role --policy-name pay --policy-document file://pay-policy.json',
      ],
    },
    {
      kind: 'task',
      text: 'Banao 4/4 — jodo. Queue ko function se jodo (event source mapping), batch size 10. Function har kharab order ' +
        'ko batchItemFailures mein lautata hai — mapping ko yeh jawab samajhna chahiye.',
      action: 'checkMapping',
      hints: [
        'Function ko kis queue ke ARN se jodoge?',
        'aws lambda create-event-source-mapping --function-name $FN --event-source-arn $PAY_Q_ARN --batch-size 10 --function-response-types ReportBatchItemFailures',
      ],
    },
    {
      kind: 'traffic',
      text: 'Ab asli load: 40 orders (30 achhe, 6 dobara aaye, 4 zehreele). Scorecard ka sab hara hona chahiye.',
      action: 'load',
      button: 'Traffic bhejo',
      hints: ['Laal aaya? Upar ke 4 Banao steps mein se kaunsa scorecard ki us line se juda hai?'],
    },
    {
      kind: 'traffic',
      text: 'Todo: kisi ne mapping se ReportBatchItemFailures hata diya. Function abhi bhi batchItemFailures lautata hai. ' +
        'Naye 40 orders aayenge. 4 zehreele orders kahan jaayenge?',
      options: ['DLQ mein, jaise pehle', 'Gayab — mapping function ka jawab nahi samjhi, poora batch safal maana aur sab delete kar diya',
        'Poora batch baar-baar retry hoga aur achhe orders bhi DLQ mein jaayenge'],
      answer: 1,
      why: 'Bina ReportBatchItemFailures ke, function ka safal return = poora batch safal. batchItemFailures wali list ko koi ' +
        'nahi padhta, toh kharab orders bhi delete ho gaye — is lab ki DLQ mein bhi nahi dikhe. Agar function exception throw karta, tab ' +
        'poora batch retry hota. Isliye yeh flag aur function ka jawab hamesha saath badlo.',
      action: 'breakPartial',
      button: 'Naya traffic bhejo',
    },
    {
      kind: 'quiz',
      text: '6 orders dobara aaye, phir bhi double charge 0 raha. Kisne bachaya?',
      options: ['SQS ne duplicate rok diye', 'DynamoDB conditional put — attribute_not_exists(orderId) — ne doosri baar charge se pehle rok diya',
        'Visibility timeout ne'],
      answer: 1,
      why: 'Standard SQS ek message dobara de sakti hai. Bachav consumer mein hai: is lab mein payment row aur ledger charge ek transaction mein likhte hain. ' +
        'Pehle se orderId hai toh dono writes rukti hain. Alag payment gateway ke liye wahi orderId idempotency key banao.',
    },
  ],
  takeaway: 'Visibility timeout ≥ 6 × function timeout, Lambda ke saath maxReceiveCount ≥ 5. Role ko sirf zaroori actions, ' +
    'sahi Resource par. ReportBatchItemFailures aur function ka batchItemFailures jawab saath chalte hain — ek ho aur doosra ' +
    'nahi, toh kharab orders chupchaap gayab. Lab mein conditional payment aur ledger charge ek saath likhe jaate hain.',
});
