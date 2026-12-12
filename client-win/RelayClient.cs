using System;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace RemoteSupport
{
    /// <summary>
    /// The WebSocket link to the relay server. Receives control messages and
    /// exposes an event for each one; sends JSON control messages and binary
    /// screen frames. All sends go through a semaphore because
    /// ClientWebSocket allows one send at a time.
    /// </summary>
    public sealed class RelayClient : IDisposable
    {
        ClientWebSocket _ws;
        readonly SemaphoreSlim _sendLock = new SemaphoreSlim(1, 1);
        CancellationTokenSource _cts;
        public event Action<string> Message;
        public event Action<string> Closed;

        public bool IsOpen => _ws != null && _ws.State == WebSocketState.Open;

        public async Task ConnectAsync(string url, CancellationToken token)
        {
            _ws?.Dispose();
            _ws = new ClientWebSocket();
            _ws.Options.KeepAliveInterval = TimeSpan.FromSeconds(20);
            await _ws.ConnectAsync(new Uri(url), token);
            _cts = new CancellationTokenSource();
            _ = Task.Run(() => ReceiveLoop(_cts.Token));
        }

        async Task ReceiveLoop(CancellationToken token)
        {
            var buffer = new byte[32 * 1024];
            var sb = new StringBuilder();
            try
            {
                while (!token.IsCancellationRequested && _ws != null && _ws.State == WebSocketState.Open)
                {
                    sb.Clear();
                    WebSocketReceiveResult result;
                    do
                    {
                        result = await _ws.ReceiveAsync(new ArraySegment<byte>(buffer), token);
                        if (result.MessageType == WebSocketMessageType.Close)
                        {
                            Closed?.Invoke("server-closed");
                            return;
                        }
                        if (result.MessageType == WebSocketMessageType.Text)
                        {
                            sb.Append(Encoding.UTF8.GetString(buffer, 0, result.Count));
                        }
                    }
                    while (!result.EndOfMessage);

                    if (sb.Length > 0) Message?.Invoke(sb.ToString());
                }
            }
            catch (Exception ex)
            {
                Closed?.Invoke(ex.Message);
            }
        }

        public async Task SendJsonAsync(object payload)
        {
            var json = JsonSerializer.Serialize(payload);
            await SendTextAsync(json);
        }

        public async Task SendTextAsync(string json)
        {
            if (!IsOpen) return;
            var bytes = Encoding.UTF8.GetBytes(json);
            await _sendLock.WaitAsync();
            try
            {
                await _ws.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, true, CancellationToken.None);
            }
            catch (Exception)
            {
                // the receive loop reports the disconnect
            }
            finally
            {
                _sendLock.Release();
            }
        }

        public async Task SendBinaryAsync(byte[] data)
        {
            if (!IsOpen) return;
            await _sendLock.WaitAsync();
            try
            {
                await _ws.SendAsync(new ArraySegment<byte>(data), WebSocketMessageType.Binary, true, CancellationToken.None);
            }
            catch (Exception)
            {
                // the receive loop reports the disconnect
            }
            finally
            {
                _sendLock.Release();
            }
        }

        public void Dispose()
        {
            try
            {
                _cts?.Cancel();
                if (_ws != null && _ws.State == WebSocketState.Open)
                {
                    _ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "bye", CancellationToken.None).Wait(500);
                }
                _ws?.Dispose();
            }
            catch (Exception)
            {
                // ignore shutdown errors
            }
        }
    }
}
