import React, { useState } from 'react';
import { Headphones, MessageSquare, Send, ChevronDown, ChevronUp } from 'lucide-react';
import { ScreenType } from '../types';
import { FAQ_ITEMS } from '../data/mockData';
import { useSignalSync } from '../context/SignalSyncContext';

interface SupportProps {
  setCurrentScreen: (screen: ScreenType) => void;
}

export const SupportScreen: React.FC<SupportProps> = ({ setCurrentScreen }) => {
  const { connectedChannel, telegramConnectionStatus } = useSignalSync();
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const [chatMessages, setChatMessages] = useState([
    { sender: 'Agent', text: 'Connected to ACSB VIP Support Desk. How can we assist you today?', time: 'Now' }
  ]);

  const handleSendMessage = (e: React.FormEvent) => {
    e.preventDefault();
    const msg = chatInput.trim();
    if (!msg) return;
    setChatMessages(prev => [
      ...prev,
      { sender: 'You', text: msg, time: 'Just now' },
      { sender: 'Agent', text: 'Thanks! A senior analyst has received your ticket and will respond shortly.', time: 'Just now' }
    ]);
    setChatInput('');
  };

  return (
    <div className="min-h-screen bg-[#0B1120] text-white pb-24 px-4 pt-6 max-w-md mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div>
          <h1 className="text-xl font-extrabold flex items-center gap-2">
            <Headphones className="w-6 h-6 text-purple-400" /> Support Center
          </h1>
          <p className="text-xs text-[#94A3B8]">24/7 Live assistance & FAQs</p>
        </div>
      </div>

      {/* Contact cards */}
      <div className="grid grid-cols-2 gap-3 mb-4">
        <div 
          onClick={() => setChatOpen(prev => !prev)}
          className={`bg-[#111827] border p-4 rounded-3xl text-center cursor-pointer transition-all ${
            chatOpen ? 'border-purple-500 shadow-lg shadow-purple-500/20' : 'border-slate-800 hover:border-purple-500'
          }`}
        >
          <MessageSquare className="w-8 h-8 text-purple-400 mx-auto mb-2" />
          <div className="font-bold text-sm">Live Chat</div>
          <div className="text-[10px] text-emerald-400 mt-0.5">
            {chatOpen ? '● Chat Connected' : '🟢 Online Now'}
          </div>
        </div>
        <div 
          onClick={() => setCurrentScreen('telegram')}
          className="bg-[#111827] border border-slate-800 p-4 rounded-3xl text-center cursor-pointer hover:border-sky-500 transition-all"
        >
          <Send className="w-8 h-8 text-sky-400 mx-auto mb-2" />
          <div className="font-bold text-sm">Telegram Bot</div>
          <div className="text-[10px] text-sky-400 mt-0.5 truncate">
            {telegramConnectionStatus === 'CONNECTED' && connectedChannel
              ? connectedChannel
              : 'Configure Bot API'}
          </div>
        </div>
      </div>

      {/* Inline VIP Live Chat Box */}
      {chatOpen && (
        <div className="bg-[#111827] border border-purple-500/40 rounded-3xl p-4 mb-6 shadow-xl">
          <div className="flex items-center justify-between mb-3 pb-2 border-b border-slate-800">
            <div className="text-xs font-bold text-purple-300 flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <span>ACSB VIP Desk • Connected</span>
            </div>
            <button
              onClick={() => setChatOpen(false)}
              className="text-[11px] text-[#94A3B8] hover:text-white cursor-pointer"
            >
              Close
            </button>
          </div>
          <div className="space-y-2 max-h-40 overflow-y-auto mb-3 pr-1">
            {chatMessages.map((m, i) => (
              <div
                key={i}
                className={`p-2.5 rounded-2xl text-xs ${
                  m.sender === 'You'
                    ? 'bg-blue-600/20 border border-blue-500/30 text-blue-100 ml-6'
                    : 'bg-[#0B1120] border border-slate-800 text-slate-300 mr-6'
                }`}
              >
                <div className="text-[10px] font-bold text-purple-400 mb-0.5">{m.sender} • {m.time}</div>
                <div>{m.text}</div>
              </div>
            ))}
          </div>
          <form onSubmit={handleSendMessage} className="flex gap-2">
            <input
              type="text"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder="Ask support a question..."
              className="flex-1 bg-[#0B1120] border border-slate-800 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-purple-500"
            />
            <button
              type="submit"
              className="px-3 py-2 bg-purple-600 hover:bg-purple-500 rounded-xl text-xs font-bold text-white cursor-pointer"
            >
              Send
            </button>
          </form>
        </div>
      )}

      {/* FAQs */}
      <h2 className="text-xs font-bold uppercase tracking-wider text-[#94A3B8] mb-3">Frequently Asked Questions</h2>
      <div className="space-y-3">
        {FAQ_ITEMS.map((item, idx) => {
          const isOpen = openFaq === idx;
          return (
            <div key={idx} className="bg-[#111827] border border-slate-800 rounded-3xl p-4 overflow-hidden">
              <button
                onClick={() => setOpenFaq(isOpen ? null : idx)}
                className="w-full flex items-center justify-between text-left font-bold text-sm cursor-pointer"
              >
                <span>{item.q}</span>
                {isOpen ? <ChevronUp className="w-4 h-4 text-purple-400" /> : <ChevronDown className="w-4 h-4 text-[#94A3B8]" />}
              </button>
              {isOpen && (
                <p className="text-xs text-[#94A3B8] mt-3 pt-3 border-t border-slate-800 leading-relaxed">
                  {item.a}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
