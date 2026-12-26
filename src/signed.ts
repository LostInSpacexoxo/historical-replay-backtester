import { randomUUID } from "node:crypto";
import { RestClient as Gate } from "gateio-api";
import * as Kucoin from "kucoin-api";
import { CBAdvancedTradeClient } from "coinbase-api";
import { RestClient as Hyperliquid } from "@siebly/hyperliquid-api";
import * as Kraken from "@siebly/kraken-api";
import * as Htx from "@siebly/htx-api";
import { MainClient, USDMClient } from "binance";
import { RestClientV5 } from "bybit-api";
import { RestClient as Okx } from "okx-api";
import { RestClientV2 } from "bitget-api";
import { D, check, type Market, type Order } from "./model.js";

type TradingClient = {
  submit: (o: Order) => Promise<unknown>;
  cancel: (id: string) => Promise<void>;
};
function exact(value: string) {
  const n = Number(value);
  check(Number.isFinite(n) && new D(n).eq(value));
  return n;
}
function integer(value: string) {
  const n = exact(value);
  check(Number.isSafeInteger(n));
  return n;
}
export function signedClient(
  { exchange, symbol, market }: Market,
  env: NodeJS.ProcessEnv,
  baseUrl?: string,
): TradingClient {
  const perp = market === "perp";
  function required(name: string) {
    const value = env[exchange.toUpperCase() + "_" + name];
    check(value);
    return value;
  }
  const endpoint = baseUrl ? { baseUrl } : {};
  if (exchange === "hyperliquid") {
    const c = new Hyperliquid({
      ...endpoint,
      privateKey: required("PRIVATE_KEY"),
    });
    return {
      async submit({ price, quantity, side }) {
        const r = await c.submitLimitOrder({
          symbol,
          side,
          price,
          size: quantity,
        });
        check(r.status === "ok");
        const s = r.response.data.statuses[0];
        check(!("error" in s));
        return "resting" in s ? s.resting.oid : s.filled.oid;
      },
      async cancel(id) {
        const r = await c.cancelOrders({
          cancels: [{ a: symbol, o: integer(id) }],
        });
        check(r.status === "ok" && r.response.data.statuses[0] === "success");
      },
    };
  }
  const apiKey = required("API_KEY"),
    apiSecret = required("API_SECRET");
  const auth = { ...endpoint, apiKey, apiSecret };
  switch (exchange) {
    case "gateio": {
      const c = new Gate(auth),
        currency_pair = symbol;
      return {
        async submit({ side, price, quantity }) {
          if (perp)
            return (
              await c.submitFuturesOrder({
                settle: "usdt",
                contract: symbol,
                size: integer(quantity) * (side === "buy" ? 1 : -1),
                price,
              })
            ).id;
          return (
            await c.submitSpotOrder({
              currency_pair,
              side,
              type: "limit",
              amount: quantity,
              price,
            })
          ).id;
        },
        async cancel(order_id) {
          const r = perp
            ? await c.cancelFuturesOrder({ settle: "usdt", order_id })
            : await c.cancelSpotOrder({ currency_pair, order_id });
          check(String(r.id) === order_id);
        },
      };
    }
    case "kucoin": {
      const options = { ...auth, apiPassphrase: required("API_PASSPHRASE") };
      if (perp) {
        const c = new Kucoin.FuturesClient(options);
        return {
          async submit({ price, quantity, side }) {
            return (
              await c.submitOrder({
                clientOid: randomUUID(),
                symbol,
                side,
                type: "limit",
                size: integer(quantity),
                price,
                leverage: 1,
              })
            ).data.orderId;
          },
          async cancel(orderId) {
            check(
              (
                await c.cancelOrderById({ orderId })
              ).data.cancelledOrderIds.includes(orderId),
            );
          },
        };
      }
      const c = new Kucoin.SpotClient(options);
      return {
        async submit({ price, quantity, side }) {
          return (
            await c.submitHFOrder({
              clientOid: randomUUID(),
              symbol,
              side,
              type: "limit",
              size: quantity,
              price,
            })
          ).data.orderId;
        },
        async cancel(orderId) {
          check(
            (await c.cancelHFOrder({ orderId, symbol })).data.orderId ===
              orderId,
          );
        },
      };
    }
    case "coinbase": {
      const c = new CBAdvancedTradeClient(auth);
      return {
        async submit({ price, quantity, side }) {
          const r = await c.submitOrder({
            product_id: symbol,
            side: side === "buy" ? "BUY" : "SELL",
            order_configuration: {
              limit_limit_gtc: { base_size: quantity, limit_price: price },
            },
          });
          check(r.success);
          return r.success_response?.order_id;
        },
        async cancel(id) {
          check((await c.cancelOrders({ order_ids: [id] })).results[0].success);
        },
      };
    }
    case "kraken": {
      if (perp) {
        const c = new Kraken.DerivativesClient(auth);
        return {
          async submit({ price, quantity, side }) {
            const { sendStatus } = await c.submitOrder({
              orderType: "lmt",
              symbol,
              side,
              size: exact(quantity),
              limitPrice: exact(price),
            });
            check(
              ["placed", "partiallyFilled", "filled"].includes(
                sendStatus.status,
              ),
            );
            return sendStatus.order_id;
          },
          async cancel(order_id) {
            check(
              (await c.cancelOrder({ order_id })).cancelStatus.status ===
                "cancelled",
            );
          },
        };
      }
      const c = new Kraken.SpotClient(auth);
      return {
        async submit({ price, quantity, side }) {
          return (
            await c.submitOrder({
              pair: symbol,
              type: side,
              ordertype: "limit",
              price,
              volume: quantity,
            })
          ).result.txid[0];
        },
        async cancel(txid) {
          check((await c.cancelOrder({ txid })).result.count === 1);
        },
      };
    }
    case "htx": {
      if (perp) {
        const c = new Htx.FuturesClient(auth);
        return {
          async submit({ price, quantity, side }) {
            return (
              await c.submitLinearSwapCrossOrder({
                contract_code: symbol,
                direction: side,
                price,
                volume: integer(quantity),
                lever_rate: 1,
                order_price_type: "limit",
                offset: "both",
              })
            ).data.order_id_str;
          },
          async cancel(order_id) {
            check(
              (
                await c.cancelLinearSwapCrossOrder({
                  contract_code: symbol,
                  order_id,
                })
              ).data.successes === order_id,
            );
          },
        };
      }
      const c = new Htx.SpotClient(auth),
        account = required("ACCOUNT_ID");
      return {
        async submit({ price, quantity, side }) {
          return (
            await c.submitOrder({
              "account-id": account,
              symbol,
              type: side === "buy" ? "buy-limit" : "sell-limit",
              amount: quantity,
              price,
            })
          ).data;
        },
        async cancel(orderId) {
          check(
            String((await c.cancelOrderById({ symbol, orderId })).data) ===
              orderId,
          );
        },
      };
    }
    case "binance": {
      const options = {
        ...endpoint,
        api_key: apiKey,
        api_secret: apiSecret,
        disableTimeSync: true,
      };
      const c = perp ? new USDMClient(options) : new MainClient(options);
      return {
        async submit({ price, quantity, side }) {
          return (
            await c.submitNewOrder({
              symbol,
              type: "LIMIT",
              timeInForce: "GTC",
              side: side === "buy" ? "BUY" : "SELL",
              price: exact(price),
              quantity: exact(quantity),
            })
          ).orderId;
        },
        async cancel(id) {
          check(
            String(
              (await c.cancelOrder({ symbol, orderId: integer(id) })).orderId,
            ) === id,
          );
        },
      };
    }
    case "bybit": {
      const c = new RestClientV5({
          ...endpoint,
          key: apiKey,
          secret: apiSecret,
        }),
        category = perp ? "linear" : "spot";
      return {
        async submit({ price, quantity, side }) {
          const r = await c.submitOrder({
            category,
            symbol,
            side: side === "buy" ? "Buy" : "Sell",
            orderType: "Limit",
            price,
            qty: quantity,
          });
          check(r.retCode === 0);
          return r.result.orderId;
        },
        async cancel(orderId) {
          const r = await c.cancelOrder({ category, symbol, orderId });
          check(r.retCode === 0 && r.result.orderId === orderId);
        },
      };
    }
    case "okx": {
      const c = new Okx({ ...auth, apiPass: required("API_PASSPHRASE") }),
        instId = symbol;
      return {
        async submit({ price, quantity, side }) {
          const [r] = await c.submitOrder({
            instId,
            side,
            ordType: "limit",
            tdMode: perp ? "cross" : "cash",
            px: price,
            sz: quantity,
          });
          check(r.sCode === "0");
          return r.ordId;
        },
        async cancel(ordId) {
          const [r] = await c.cancelOrder({ instId, ordId });
          check(r.sCode === "0" && r.ordId === ordId);
        },
      };
    }
    case "bitget": {
      const c = new RestClientV2({
        ...auth,
        apiPass: required("API_PASSPHRASE"),
      });
      const p = {
        symbol,
        productType: "USDT-FUTURES" as const,
        marginCoin: "USDT",
      };
      return {
        async submit({ price, quantity, side }) {
          const order = {
            symbol,
            side,
            orderType: "limit" as const,
            price,
            size: quantity,
            force: "gtc" as const,
          };
          const r = perp
            ? await c.futuresSubmitOrder({
                ...order,
                ...p,
                marginMode: "crossed",
              })
            : await c.spotSubmitOrder(order);
          check(r.code === "00000");
          return r.data.orderId;
        },
        async cancel(orderId) {
          const r = perp
            ? await c.futuresCancelOrder({ ...p, orderId })
            : await c.spotCancelOrder({ symbol, orderId });
          check(r.code === "00000" && r.data.orderId === orderId);
        },
      };
    }
  }
}
