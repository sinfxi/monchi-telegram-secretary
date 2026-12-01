import text_to_peech
import telebot
import time
import os
import telebot , logging
from telebot import apihelper

logger = telebot.logger
telebot.logger.setLevel(logging.DEBUG)

TOKEN = "2058262810:4H-syx7ZoNsjy-vAGqv_80jHfpqiezyPRtQ"

bot = telebot.TeleBot(TOKEN)

@bot.message.handler(commands=["start"])
def start(massage):
   bot.reply_to(message, 'درود بازو فعال میباشد')

@bot.message_handler(func= lambda m: True)
def all(message):
    bot.send_message(message.chat.id , ">,,,,,,,,,,,,,درود,,,,,,,,,,,,<")
    bot.send_message(message.chat.id , ">لطفا کمی صبر کنید .....<")
    time(3)
    bot.send_message(message.chat.id , "در حال ساخت ویس ")
    time(2)
    file_name= f"{time.time()}.mp3"
    text_to_speech.save(message.text, "en" "jer" "IN" "JP", file=file_name,slow=False)
    bot.send_voice(chat_id= message.chat_id, voice = open(file_name ,'rb'))
    os.rimove(file_name)

bot.infinity_polling()