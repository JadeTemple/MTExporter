const express = require('express');
const bodyParser = require('body-parser');
const client = require('prom-client');

const app = express();

app.use(bodyParser.urlencoded({ extended: true }));

// Prometheus Registry
const register = new client.Registry();
client.collectDefaultMetrics({ register });

// Account Metrics
const mt4_balance = new client.Gauge({ name: 'mt4_balance', help: 'Account Balance' });
const mt4_equity = new client.Gauge({ name: 'mt4_equity', help: 'Account Equity' });
const mt4_margin_free = new client.Gauge({ name: 'mt4_margin_free', help: 'Free Margin' });
const mt4_open_trades = new client.Gauge({ name: 'mt4_open_trades', help: 'Number of Open Trades' });
const mt4_trade_info = new client.Gauge({
  name: 'mt4_trade_info',
  help: 'Trade info by label',
  labelNames: ['ticket', 'symbol', 'type', 'lots']
});
const mt4_rate_bid = new client.Gauge({
  name: 'mt4_rate_bid',
  help: 'Bid price per symbol',
  labelNames: ['symbol'],
  registers: [register],
});

const mt4_rate_ask = new client.Gauge({
  name: 'mt4_rate_ask',
  help: 'Ask price per symbol',
  labelNames: ['symbol'],
  registers: [register],
});
register.registerMetric(mt4_trade_info);
register.registerMetric(mt4_balance);
register.registerMetric(mt4_equity);
register.registerMetric(mt4_margin_free);
register.registerMetric(mt4_open_trades);
register.registerMetric(mt4_rate_bid);
register.registerMetric(mt4_rate_ask);

// In-memory store (replaces Redis)
let account = {
  balance: 0,
  equity: 0,
  margin_free: 0
};

let openOrderIDs = [];   // array of ticket strings
let orders = {};         // { [ticket]: { [field]: value, ... } }

let rates = {};          // { [symbol]: { bid?: number, ask?: number } }

app.post('/mt4data', async (req, res) => {
  const body = req.body;

  // Save account info
  account.balance = parseFloat(body.balance || 0);
  account.equity = parseFloat(body.equity || 0);
  account.margin_free = parseFloat(body.margin_free || 0);

  // Save open trades
  const newOpenOrderIDs = [];
  const newOrders = {};

  for (const key in body) {
    const match = key.match(/^order_(\d+)_(.+)$/);
    if (match) {
      const [_, ticket, field] = match;
      newOpenOrderIDs.push(ticket);

      if (!newOrders[ticket]) {
        newOrders[ticket] = {};
      }
      newOrders[ticket][field] = body[key];
    }
  }

  if (newOpenOrderIDs.length > 0) {
    openOrderIDs = newOpenOrderIDs;
    orders = newOrders;
  }

  // Save exchange rates
  for (const key in body) {
    const match = key.match(/^rate_(.+?)_(bid|ask)$/);
    if (match) {
      const [, symbolRaw, side] = match;
      const symbol = symbolRaw.replace(/_/g, '.'); // undo underscore replacement
      const value = parseFloat(body[key]);

      if (!rates[symbol]) {
        rates[symbol] = {};
      }
      rates[symbol][side] = value;
    }
  }

  res.sendStatus(200);
});

// Prometheus metrics endpoint
app.get('/metrics', async (req, res) => {
  // Set account metrics
  mt4_balance.set(account.balance);
  mt4_equity.set(account.equity);
  mt4_margin_free.set(account.margin_free);

  // Count trades
  mt4_open_trades.set(openOrderIDs.length);

  // Dynamic trade info
  for (const ticket of openOrderIDs) {
    const trade = orders[ticket];
    if (trade && trade.symbol) {
      mt4_trade_info.labels(
        ticket,
        trade.symbol,
        trade.type == '0' ? 'BUY' : 'SELL',
        trade.lots || '0'
      ).set(1); // Set to 1 to indicate trade exists
    }
  }

  // Exchange rate metrics
  for (const symbol in rates) {
    const r = rates[symbol];
    if (r.bid !== undefined) {
      mt4_rate_bid.set({ symbol }, r.bid);
    }
    if (r.ask !== undefined) {
      mt4_rate_ask.set({ symbol }, r.ask);
    }
  }

  res.set('Content-Type', register.contentType);
  res.end(await register.metrics());
});

app.listen(80, () => {
  console.log('🚀 Prometheus Exporter listening at http://localhost:80/metrics');
});
