AG.asliLabs.push({
  id: 'batch-consumer',
  icon: '💻',
  title: 'Ek kharab order, poora batch?',
  kindLabel: 'Code lab',
  minutes: 20,
  pitch: 'Apna Python SQS consumer likho — partial batch response, local AWS Emulator par',
  level: 'lambda',
  xp: 120,
  story: 'ShopKaro ka packing function SQS se 10-10 orders ka batch leta hai. Abhi ek bhi kharab order aaye toh poora batch ' +
    'fail hota hai — 9 achhe orders bhi baar-baar retry ho sakte hain aur DLQ tak pahunch sakte hain. Code tum theek karoge.',
  steps: [
    {
      kind: 'setup',
      text: 'Function shopkaro-packing (Python 3.12, timeout 2 s) starter code ke saath deploy hoga.',
    },
    {
      kind: 'predict',
      text: 'Starter code mein koi try/except nahi. 5 orders ke batch mein ek order ka pincode galat hai. Function ka kya hoga?',
      options: ['Galat order chhod kar baaki 4 pack ho jaate hain', 'Pehle kharab order par exception — function crash, poora batch fail',
        'Lambda khud kharab order ko alag kar deta hai'],
      answer: 1,
      run: {
        cmd: 'aws lambda invoke --function-name $FN --payload fileb://sample-event.json out.json',
        match: 'lambda invoke.*(\\$FN|shopkaro-packing)',
        say: 'Ek sample batch chalao (sample-event.json lab folder mein hai), phir: cat out.json',
        expect: [{ want: ['functionError'], miss: 'FunctionError nahi dikha — kya code pehle hi badal diya? "↺ Lab shuru se" dabao.' }],
      },
      why: 'Exception handler ke bahar gaya toh Lambda poore invoke ko fail maanta hai. SQS ke saath iska matlab: batch ke saare ' +
        'messages dobara aayenge — achhe bhi. FunctionError: Unhandled isi ka nishaan hai.',
    },
    {
      kind: 'code',
      text: 'handler() theek karo: har record alag se try karo. Jo fail ho (galat pincode ya tooti JSON), sirf uska messageId ' +
        'batchItemFailures mein lautao: {"batchItemFailures": [{"itemIdentifier": "<messageId>"}]}. ' +
        '"Deploy + test" tumhare local account se Python chalayega. Sirf apna ya bharose ka code chalao. Emulator par 3 test honge.',
      action: 'deployTest',
      starter: "import json\n\n\ndef process(order):\n    \"\"\"Order pack karo. Galat pincode par ValueError.\"\"\"\n    if order.get(\"pincode\") == \"00000\":\n        raise ValueError(\"galat pincode\")\n    return \"packed \" + order[\"orderId\"]\n\n\ndef handler(event, context):\n    # TODO: har record ke liye process() chalao.\n    # Jo record fail ho (kharab JSON bhi!), sirf uska messageId batchItemFailures mein lautao.\n    for rec in event[\"Records\"]:\n        order = json.loads(rec[\"body\"])\n        process(order)   # abhi: ek bhi fail = poora batch fail\n    return {}\n",
      hints: [
        'try/except kahan rakhoge taaki ek galti ke baad agla order bhi chale?',
        'json.loads bhi fail ho sakta hai — usse bhi try ke andar rakho.',
        'failures list banao; except mein failures.append({"itemIdentifier": rec["messageId"]}); aakhir mein return {"batchItemFailures": failures}',
      ],
    },
    {
      kind: 'traffic',
      text: 'Ab asli pipeline: queue + DLQ + mapping (ReportBatchItemFailures ke saath) tumhare function se judegi, aur 10 orders ' +
        'aayenge — 2 zehreele. DLQ mein kitne orders pahunchenge?',
      options: ['0 — sab pack ho jaayenge', '2 — sirf zehreele', '10 — poora batch'],
      answer: 1,
      why: 'Tumhara function sirf 2 messageId lautata hai, aur mapping ReportBatchItemFailures samajhti hai. Toh sirf woh 2 ' +
        'retry hote hain, aur 5 delivery ke baad DLQ. Baaki 8 ke liye function retry nahi maangta.',
      action: 'liveRun',
      button: 'Asli traffic bhejo',
    },
    {
      kind: 'quiz',
      text: 'Kab poore batch ko fail karna (exception) theek hai?',
      options: ['Kabhi nahi', 'Jab galti har record ki nahi, system ki ho — jaise database hi down hai; tab sabko retry karna theek',
        'Hamesha — simple rehta hai'],
      answer: 1,
      why: 'Partial batch response record ki apni galti ke liye hai. Agar database down hai toh har record fail hoga — tab ' +
        'poora batch retry hona hi sahi hai. Faisla: galti kis cheez ki hai?',
    },
  ],
  takeaway: 'SQS batch mein har record ko alag try karo aur sirf fail hue messageId lautao (ReportBatchItemFailures ke saath). ' +
    'Koi failure nahi toh khaali list. Tooti JSON bhi record ki galti hai. System down ho toh poora batch retry hona theek.',
});
