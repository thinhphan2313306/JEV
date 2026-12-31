# JEV Trader

Paper-trading platform for any symbol (gold, crypto, forex, stocks, indices) driven by the TypeSafe JEV (System One) model. On every candle it sends market data, multi-timeframe indicators and a rendered chart image to JEV, which predicts whether the next candle goes up or down. Calls are settled and scored automatically.

## Run

```
node server.js
```

Open http://localhost:3000, enter your JEV API key under Configuration, choose a data source (OANDA Practice or Twelve Data for real XAUUSD/forex, needing a free token/key; Binance and Yahoo Finance need none) and any symbol such as PAXGUSDT, BTCUSDT, EURUSD=X, AAPL, ^GSPC, GC=F, set the spread in price units, pick an interval (M1–D1) and press **Predict now** or enable **Auto**. Requires Node.js 18+; no dependencies.

Paper trading only, not financial advice.


