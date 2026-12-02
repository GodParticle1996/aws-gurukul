AG.asliLabs.push({
  id: 'key-disabled',
  icon: '🗝️',
  title: 'Key band, checkout band',
  kindLabel: 'Asli Chaos',
  minutes: 12,
  pitch: 'Cleanup script ne KMS key delete ke liye schedule kar di — 7 din ke andar bachao, sahi order mein',
  level: 'security',
  xp: 100,
  story: 'ShopKaro customers ke card tokens KMS key (alias/shopkaro-pay) se encrypted rakhta hai. Checkout Lambda har payment ' +
    'par token decrypt karta hai. Kal raat 2 baje ek "cost cleanup" script chali. Subah se har checkout fail ho raha hai.',
  steps: [
    {
      kind: 'setup',
      text: 'KMS key, cards table (3 customers ke encrypted tokens), checkout function banenge. Ek baar checkout chalega — phir ' +
        'raat ki cleanup script. Log: cat cleanup-log.txt',
    },
    {
      kind: 'predict',
      text: 'cat cleanup-log.txt padho. Tokens table mein abhi bhi pade hain. Checkout chalao: kya hoga?',
      options: ['Chal jaayega — data toh pehle hi encrypt ho chuka, table mein hai',
        'Fail — key band (deletion ke liye scheduled) hai, toh decrypt nahi hoga', 'Fail — table bhi delete ho gayi'],
      answer: 1,
      run: {
        cmd: 'aws lambda invoke --function-name $FN --payload \'{"customerId":"C-1"}\' out.json',
        match: 'lambda invoke.*(\\$FN|shopkaro-checkout)',
        say: 'Checkout chalao, phir cat out.json:',
        expect: [{ want: ['functionError'], miss: 'Checkout chal gaya? Kya key pehle hi bacha li? "↺ Lab shuru se" dabao.' }],
      },
      why: 'Encrypted data bina key ke sirf bekaar bytes hain. Key PendingDeletion state mein hai, toh har Decrypt ' +
        'KMSInvalidStateException deta hai (sirf disabled key par DisabledException aata). Table safe hai, par koi padh nahi sakta.',
    },
    {
      kind: 'predict',
      text: 'Jaldi theek karte hain: aws kms enable-key --key-id $KEY. Kya hoga?',
      options: ['Key chalu, checkout wapas', 'Error — key abhi bhi deletion ke liye scheduled hai; pehle deletion cancel karni padegi',
        'Key chalu, par 7 din baad phir bhi delete ho jaayegi'],
      answer: 1,
      run: {
        cmd: 'aws kms enable-key --key-id $KEY',
        match: 'kms enable-key',
        expect: [{ want: ['err:KMSInvalidStateException'], miss: 'Enable ho gaya? Toh deletion pehle hi cancel ho chuki thi. "↺ Lab shuru se" dabao.' }],
      },
      why: 'PendingDeletion wali key ko seedha enable nahi kar sakte. Pehle cancel-key-deletion — tab key Disabled state mein ' +
        'aati hai (Enabled nahi). Phir enable-key.',
    },
    {
      kind: 'task',
      text: 'Key bachao aur checkout chalu karo — sahi order mein. "Check karo" teeno customers ka checkout chalayega.',
      action: 'rescue',
      hints: [
        'Key ko PendingDeletion se bahar kaunsa command nikalta hai?',
        'aws kms cancel-key-deletion --key-id $KEY — phir aws kms describe-key --key-id $KEY se state dekho.',
        'aws kms enable-key --key-id $KEY',
      ],
    },
    {
      kind: 'quiz',
      text: 'Agar kisi ko pata na chalta aur 7 din nikal jaate?',
      options: ['AWS Support key wapas la deta', 'Key hamesha ke liye gayi — us key se encrypted saara data bhi kabhi decrypt nahi hoga',
        'Table ka backup restore karke data padh lete'],
      answer: 1,
      why: 'KMS key delete hona wapas nahi hota. Backup bhi usi key se encrypted ciphertext hai, toh woh bhi bekaar. Isliye waiting ' +
        'period kam se kam 7 din (default 30) hota hai — galti pakadne ka mauka.',
    },
    {
      kind: 'quiz',
      text: 'Cleanup script ko safe kaise banaoge?',
      options: ['Seedha delete karo, waiting period ka kya faayda',
        'Pehle sirf disable karo aur kuch din dekho kya tootta hai; deletion lambe window (jaise 30 din) ke saath; key use ki koshish par alarm',
        'Key rotation band kar do'],
      answer: 1,
      why: 'AWS bhi yahi kehta hai: delete se pehle disable karke dekho. Pending deletion ke dauran koi key use karne ki koshish kare ' +
        '(CloudTrail mein dikhta hai) toh alarm bajao — matlab key abhi bhi kaam ki hai.',
    },
  ],
  takeaway: 'KMS key gayi toh us se encrypted data bhi gaya — backup bhi. Deletion ka waiting period (7–30 din) bachav ka mauka hai: ' +
    'cancel-key-deletion → key Disabled → enable-key. Cleanup mein pehle disable karo, use par alarm rakho, phir lambe window ke saath delete.',
});
