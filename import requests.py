gad = float(input(" 1.75 قد خود را وارد کنید مثلا (: "))
vazn = float(input("وزن خود را وارد کنید مثال : "))

bmi = vazn / (gad ** 2)
print(f"\nbmi شما :{bmi:.2f}")

if bmi < 18.5:
    print("shoma kam bood vazn darid.")
elif 18.5 <=bmi<30:
    extra_weight = vazn - (24.9 * vazn ** 2)
    print ('shoma ezafe vazn darid:.')
    print(f"میزان اضافه وزن تثریبی {extra_weight:.1f}کیلوگرم")
else
extra_weight = vazn - (24.9 * gad ** 2 )

print("شما چاق هستید.")
print(f"میزان اضافه وزنی تقریبی:{extra_weight:.1f}کیلوگرم")                  