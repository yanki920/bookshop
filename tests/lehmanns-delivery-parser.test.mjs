import test from 'node:test';
import assert from 'node:assert/strict';
import {LEHMANNS_DELIVERY_SENDER, parseLehmannsDelivery} from '../hosted/lehmanns-delivery-parser.mjs';

const message = {
  from: `Lehmanns Trade Portal <${LEHMANNS_DELIVERY_SENDER}>`,
  subject: 'A shipment from order #LB987654 has been delivered',
  text: [
    'Lehmanns Trade Portal','','Order #LB987654','','-----------------------------',
    'Your order has been delivered','-----------------------------','','UPS tracking number: 1ZEXAMPLE000000001',
    '( https://example.invalid/track )','','Items in this shipment','----------------------','',
    'A long book title wrapped over','two lines × 1','','ספר לדוגמה כרך ב × 4','','If you have any questions, reply to this email.',
  ].join('\r\n'),
};

test('reads wrapped lines and quantities, without counting the tracking URL or footer', () => {
  assert.deepEqual(parseLehmannsDelivery(message), {
    reference:'LB987654', tracking:'1ZEXAMPLE000000001', complete:true,
    lines:[{title:'A long book title wrapped over two lines',quantity:1},{title:'ספר לדוגמה כרך ב',quantity:4}],
  });
});

test('ignores forecast messages, replies and a different sender; never guesses missing quantities', () => {
  for (const change of [{subject:'A shipment from order #LB987654 is out for delivery'}, {subject:'Re: '+message.subject},
    {from:'Lehmanns Trade Portal <other@example.invalid>'}]) {
    assert.equal(parseLehmannsDelivery({...message,...change}),null);
  }
  for (const text of [message.text.replace('× 4',''),message.text.replace('× 4','× 0'),
    message.text.replace('Order #LB987654','Order #LB987655'),'> '+message.text]) {
    const parsed = parseLehmannsDelivery({...message,text});
    assert.equal(parsed.complete,false);
    assert.deepEqual(parsed.lines,[]);
  }
});

test('can use Shopify HTML when the plain MIME body is unavailable or incomplete', () => {
  const html = '<h2>Your order has been delivered</h2><p>Order #LB987654</p><p>UPS tracking number: <a>1ZEXAMPLE000000001</a></p>'
    + '<h3>Items in this shipment</h3><span class="order-list__item-title">ספר &amp; Book &#34;Edition&#34;&nbsp;&times;&nbsp;2</span>'
    + '<blockquote><span class="order-list__item-title">Quoted item × 9</span></blockquote>';
  const parsed = parseLehmannsDelivery({...message,text:'',html});
  assert.equal(parsed.tracking,'1ZEXAMPLE000000001');
  assert.equal(parsed.complete,true);
  assert.deepEqual(parsed.lines,[{title:'ספר & Book "Edition"',quantity:2}]);
});
